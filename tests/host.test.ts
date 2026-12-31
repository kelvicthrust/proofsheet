import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, copyFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startHost } from '../packages/host/src/index.ts';

test('real HTTP, origin + scope denial, lost receipt, restart, claim, acknowledgement and revision', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'proofsheet-'));
  const path = join(dir, 'review.json'),
    root = await mkdtemp(join(tmpdir(), 'psstate-'));
  const packet = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
  const batch = JSON.parse(readFileSync('docs/tech/batch.example.json', 'utf8'));
  await writeFile(path, JSON.stringify(packet));
  await copyFile('tests/fixtures/modal.html', join(dir, 'modal.html'));
  let host = await startHost({ root, port: 0 });
  t.after(async () => {
    await host.close();
    await Promise.all([dir, root].map((p) => rm(p, { recursive: true, force: true })));
  });
  const request = { workspace: dir, path };
  const { review, url, digest } = await host.invoke('open', request);
  assert.equal(digest, batch.digest);
  batch.review = review;
  const endpoint = (route: string, id = review) => host.origin + '/v1/reviews/' + id + '/' + route;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Origin: host.origin };
  const post = (route: string, body: unknown, h = headers) =>
    fetch(endpoint(route), { method: 'POST', headers: h, body: JSON.stringify(body) });
  const grant = new URL(url).hash.split('=')[1];
  assert.equal(
    (await post('exchange', { grant }, { ...headers, Origin: 'http://localhost:1234' })).status,
    403,
  );
  const result = await post('exchange', { grant });
  assert.equal(result.status, 200);
  const session = (await result.json()) as any;
  assert.equal((await post('exchange', { grant })).status, 401);
  headers.Authorization = 'Bearer ' + session.bearer;
  assert.equal((await post('batches', batch)).status, 403);
  headers['X-Proofsheet-Request'] = session.requestToken;
  await writeFile(join(dir, 'other.json'), JSON.stringify(packet));
  const other = await host.invoke('open', { workspace: dir, path: join(dir, 'other.json'), fresh: true });
  assert.equal((await fetch(endpoint('state', other.review), { headers })).status, 401);
  assert.equal((await post('batches', { ...batch, digest: 'c'.repeat(64) })).status, 409);
  const sent = await post('batches', batch);
  assert.equal(sent.status, 200);
  await sent.body?.cancel();
  const port = host.port;
  await host.close();
  host = await startHost({ root, port });
  const again = await post('batches', batch);
  assert.equal(again.status, 200);
  const receipt = (await again.json()) as any;
  assert.deepEqual(receipt.items, ['A7', 'N7', 'M7']);
  assert.deepEqual(await (await fetch(endpoint('receipts/B7'), { headers })).json(), receipt);
  const { lease } = await host.invoke('claim', { review, owner: 'test' });
  const ids = (await host.invoke('resume', { review })).items;
  assert.equal(ids.length, 3);
  await host.invoke('ack', { review, lease, operationId: 'ack1', items: [{ id: 'A7', version: 1 }] });
  await host.invoke('reply', {
    review,
    lease,
    operationId: 'reply1',
    input: { text: 'Saved five.', items: [{ id: 'A7', version: 2, outcome: 'answered' }] },
  });
  assert.equal((await host.invoke('resume', { review })).items.length, 2);
  await writeFile(path, JSON.stringify({ ...packet, summary: 'Updated policy' }));
  const revision = await host.invoke('open', { ...request, base: 1, lease, grant: false });
  assert.equal(revision.revision, 2);
  assert.deepEqual(await (await post('batches', batch)).json(), receipt);
  assert.equal((await post('batches', { ...batch, batchId: 'new' })).status, 409);
});

test('only authenticated state requests renew browser liveness, including 304s', async (t) => {
  const { transport } = await import('../packages/host/src/transport.ts');
  const { EventEmitter } = await import('node:events');
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let detached = 0;
  const http = transport({
    root: '',
    web: '',
    origin: () => 'http://localhost',
    onAttach: () => {},
    onDetach: () => {
      detached++;
    },
    db: {
      send: async (_scope, op) => (op === 'state' ? { cursor: 1, presence: {} } : { cursor: 1 }),
      close: async () => {},
    },
  });
  t.after(() => http.close());
  async function request(action: string, bearer: string, tag = '') {
    const response = Object.assign(new EventEmitter(), {
      tag: '',
      status: 0,
      setHeader(name: string, value: string) {
        if (name === 'ETag') this.tag = value;
      },
      writeHead(status: number) {
        this.status = status;
      },
      write() {},
      end() {
        response.emit('close');
      },
    });
    http.handle(
      {
        method: 'GET',
        url: '/v1/reviews/r/' + action,
        headers: { host: 'localhost', authorization: 'Bearer ' + bearer, 'if-none-match': tag },
      } as unknown as Parameters<typeof http.handle>[0],
      response as unknown as Parameters<typeof http.handle>[1],
    );
    await Promise.resolve();
    return response;
  }
  await request('events', 'one');
  await request('events', 'two');
  const { tag } = await request('state', 'one');
  t.mock.timers.tick(60000);
  assert.equal((await request('state', 'one', tag)).status, 304);
  t.mock.timers.tick(30000);
  assert.equal(http.browsers('r'), 1);
  assert.equal(detached, 0);
  t.mock.timers.tick(60000);
  assert.equal(http.idle(), true);
  assert.equal(detached, 1);
});
