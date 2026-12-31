// One plan keeps one review: publishing from a new folder, and stopping likely duplicates.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { canonical, type Packet } from '../packages/contracts/src/index.ts';
import { startHost } from '../packages/host/src/index.ts';
import { claim } from '../packages/host/src/store/access.ts';
import { Store } from '../packages/host/src/store.ts';

const origin = 'http://127.0.0.1:8000';
const example = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8')) as Packet;
const [first] = example.questions.filter((q) => q.kind === 'single');
const plan: Packet = {
  ...example,
  assets: [],
  changes: [],
  documents: [
    {
      id: 'policy',
      title: 'Policy',
      sources: [],
      blocks: [{ id: 'history', kind: 'prose', markdown: 'Keep every version.' }],
    },
  ],
  questions: ['Q1', 'Q2', 'Q3', 'Q4'].map((id) => ({ ...first!, id, context: 'history' })),
};
const revised = (summary: string, more: Partial<Packet> = {}): Packet => ({ ...plan, summary, ...more });
function source(folder: string, packet = plan) {
  const digest = createHash('sha256')
    .update(canonical({ packet, blobs: {} }))
    .digest('hex');
  return { workspace: folder, path: `${folder}/plan.json`, packet, blobs: {}, digest };
}

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'ps-one-'));
  const store = new Store(join(root, 'history.sqlite'), () => Date.UTC(2026, 11, 31));
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true });
  });
  const opened = store.open(source('/round-1'));
  const everything = () =>
    store.database.transaction(false, () =>
      ['reviews', 'revisions', 'questions', 'events', 'watched', 'items', 'leases'].map((table) =>
        store.database.all(`SELECT * FROM ${table} ORDER BY 1,2`),
      ),
    );
  /** The call fails, and nothing at all is stored. */
  const refused = (action: () => unknown, expected: object) => {
    const before = everything();
    assert.throws(action, expected);
    assert.deepEqual(everything(), before);
  };
  return { store, ...opened, refused };
}

test('a plan updated from a new folder keeps its review, link and answers', (t) => {
  const { store, review, digest, epoch } = fixture(t);
  const session = store.exchange(review, origin, store.issue(review, origin));
  store.submit(review, {
    schemaVersion: 1,
    review,
    epoch,
    revision: 1,
    digest,
    batchId: 'B',
    end: false,
    items: plan.questions.map((q) => ({
      id: 'A' + q.id,
      kind: 'answer',
      question: q.id,
      version: 0,
      answer: { kind: 'choice', values: ['keep'] },
      ...(q.id === 'Q3' ? { note: 'What about phones?' } : {}),
    })),
  });
  const next = store.open({ ...source('/round-2', revised('Phones added.')), review, base: 1 });
  assert.deepEqual([next.review, next.revision, next.moved], [review, 2, true]);
  // The page the owner already has open still works.
  assert.ok(store.authorize(review, origin, session.bearer, session.requestToken));
  const { questions } = store.state(review);
  assert.deepEqual(
    questions.map((q) => q.state),
    ['answered', 'answered', 'answered', 'answered'],
  );

  // The new file is the source from now on. The earlier one no longer reaches this review.
  const third = store.open({ ...source('/round-2', revised('Again.')), base: 2 });
  assert.deepEqual([third.review, third.revision, third.moved], [review, 3, undefined]);
  assert.throws(() => store.open({ ...source('/round-1', revised('Late.')), base: 3, automatic: true }), {
    code: 'stale_watch',
  });
  // Unchanged content still records where it now lives, without a new revision.
  const same = store.open({ ...source('/round-3', revised('Again.')), review, base: 3 });
  assert.deepEqual([same.review, same.revision, same.moved], [review, 3, true]);
  assert.equal(store.open(source('/round-3', revised('Again.'))).review, review);
  assert.equal(store.list().length, 1);
});

test('a reused watched path cannot publish a late refresh to a different review', (t) => {
  const { store, review, refused } = fixture(t);
  store.open({ ...source('/round-2'), review, base: 1 });
  store.open({ ...source('/round-1'), fresh: true });
  refused(
    () =>
      store.open({
        ...source('/round-1', revised('Late.')),
        automatic: true,
        watchedReview: review,
        base: 1,
      }),
    { code: 'stale_watch' },
  );
});

test('an update that is not safe changes nothing', (t) => {
  const { store, review, epoch, refused } = fixture(t);
  const next = source('/round-2', revised('Next.'));
  refused(() => store.open({ ...source('/round-2', revised('Next.', { key: 'other' })), review, base: 1 }), {
    status: 409,
    code: 'key',
  });
  refused(() => store.open({ ...next, review }), { status: 422, code: 'base' });
  refused(() => store.open({ ...next, review: 'unknown', base: 1 }), { status: 404 });

  // Someone else published first, with or without new content here.
  store.open({ ...source('/round-1', revised('First.')), base: 1 });
  refused(() => store.open({ ...next, review, base: 1 }), { status: 409, code: 'base' });
  refused(() => store.open({ ...source('/round-2', revised('First.')), review, base: 1 }), {
    status: 409,
    code: 'base',
  });

  const current = source('/round-1', revised('First.'));
  refused(() => store.open({ ...current, review, base: 1 }), { status: 409, code: 'base' });

  // The file already has its own review.
  const other = store.open({ ...source('/taken'), fresh: true }).review;
  refused(
    () => store.open({ ...source('/taken', revised('Next.')), review, base: 2 }),
    (error: Error) => {
      assert.match(error.message, new RegExp(`${other}.*never merged`));
      return true;
    },
  );

  // Another agent holds the review. Its own handle is the only way in.
  const lease = store.database.write(review, (h) => claim(store.database, h, 'agent', false));
  refused(() => store.open({ ...next, review, base: 2 }), { status: 409, code: 'lease' });
  refused(() => store.open({ ...source('/round-2', revised('First.')), review, base: 2 }), {
    status: 409,
    code: 'lease',
  });
  refused(() => store.open({ ...current, review, base: 2 }), { status: 409, code: 'lease' });
  assert.equal(store.open({ ...next, review, base: 2, lease }).revision, 3);
  store.release(review, lease);

  // An ended review stays ended.
  const grant = store.exchange(review, origin, store.issue(review, origin));
  const id = store.authorize(review, origin, grant.bearer, grant.requestToken);
  const { version, digest } = store.state(review);
  store.decide(review, { kind: 'end', operationId: 'end', epoch, revision: 3, digest, version }, id);
  refused(() => store.open({ ...source('/round-4', revised('Late.')), review, base: 3 }), {
    status: 410,
    code: 'closed',
  });
});

test('opening the same plan again stops and names the review to update', (t) => {
  const { store, review, refused } = fixture(t);
  const again = source('/round-2', revised('Next.'));
  refused(
    () => store.open(again),
    (error: Error) => {
      assert.match(error.message, new RegExp(`revise --review ${review} --base 1 -- SOURCE`));
      assert.match(error.message, /--new/);
      return true;
    },
  );
  refused(
    () => store.open({ ...again, base: 1 }),
    (error: Error & { code: string }) => {
      assert.equal(error.code, 'missing');
      assert.match(error.message, new RegExp(`revise --review ${review} --base 1 -- SOURCE`));
      return true;
    },
  );
  // A different project or key is a different plan.
  store.open(source('/elsewhere', revised('Next.', { project: 'Quay' })));
  store.open(source('/another', revised('Next.', { key: 'another' })));
  refused(() => store.open({ ...source('/none', revised('Next.', { key: 'none' })), base: 1 }), {
    message: 'No matching review exists at this source.',
  });

  const separate = store.open({ ...again, fresh: true }).review;
  assert.notEqual(separate, review);
  // Once separate, its own file opens it without the flag, and the flag cannot split it again.
  assert.equal(store.open(again).review, separate);
  refused(() => store.open({ ...again, fresh: true }), { status: 409, code: 'source' });
});

test('plain HTML files share a key and never count as the same plan', (t) => {
  const { store } = fixture(t);
  const html = (folder: string) => source(folder, revised(folder, { key: 'legacy' }));
  assert.notEqual(store.open(html('/a')).review, store.open(html('/b')).review);
});

test('the watcher follows the new file and ignores a late change to the old one', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ps-one-')));
  const write = (folder: string, packet: Packet) => {
    mkdirSync(join(root, folder), { recursive: true });
    const path = join(root, folder, 'plan.json');
    writeFileSync(path, JSON.stringify(packet));
    return { path, workspace: join(root, folder) };
  };
  mkdirSync(join(root, 's'), { mode: 0o700 });
  const host = await startHost({ root: join(root, 's'), port: 0 });
  const stop = new AbortController();
  t.after(async () => {
    stop.abort();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  });
  const { review, url } = await host.invoke('open', write('one', plan));
  const objects = join(root, 's', 'objects');
  const before = readdirSync(join(root, 's')).includes('objects') ? readdirSync(objects) : [];
  const html = join(root, 'wrong.html');
  writeFileSync(html, '<!doctype html><body>Do not save this</body>');
  await assert.rejects(host.invoke('open', { workspace: root, path: html, review, base: 1 }), {
    code: 'key',
  });
  assert.deepEqual(readdirSync(join(root, 's')).includes('objects') ? readdirSync(objects) : [], before);
  const base = `${host.origin}/v1/reviews/${review}`;
  const headers = { 'Content-Type': 'application/json', Origin: host.origin };
  const grant = new URL(url).hash.split('=')[1];
  const session = (await (
    await fetch(`${base}/exchange`, { method: 'POST', headers, body: JSON.stringify({ grant }) })
  ).json()) as { bearer: string };
  const events = await fetch(`${base}/events?after=0`, {
    headers: { ...headers, Authorization: `Bearer ${session.bearer}` },
    signal: stop.signal,
  });
  assert.equal(events.status, 200);
  let hints = '';
  const reading = events
    .body!.pipeThrough(new TextDecoderStream())
    .pipeTo(
      new WritableStream({
        write(chunk) {
          hints += chunk;
        },
      }),
    )
    .catch((error) => {
      if (!stop.signal.aborted) throw error;
    });
  const revision = async () => (await host.invoke('status', { review })).revision as number;
  const reaches = async (wanted: number) => {
    for (let i = 0; i < 100 && (await revision()) !== wanted; i++) await delay(50);
    assert.equal(await revision(), wanted);
  };
  await delay(300);
  write('one', revised('Watched.'));
  await reaches(2);
  const moved = await host.invoke('open', {
    ...write('two', revised('Moved.')),
    review,
    base: 2,
    grant: false,
  });
  assert.deepEqual([moved.review, moved.revision], [review, 3]);
  await delay(300);
  write('one', revised('Late change to the old file.'));
  await delay(700);
  assert.equal(await revision(), 3);
  write('two', revised('Edited in its new place.'));
  await reaches(4);
  stop.abort();
  await reading;
  assert.match(hints, /event: changed/);
  assert.doesNotMatch(hints, /event: invalid-source/);
});
