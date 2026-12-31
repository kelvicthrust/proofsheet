// M2 recoverability, delayed-return, crash-window, F02 cursor recovery, and
// end-to-end T4 fake-executable verification.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { canonical, type Batch, type Packet } from '../packages/contracts/src/index.ts';
import { startHost } from '../packages/host/src/index.ts';
import type { PickupConfig } from '../packages/host/src/pickup/exec.ts';
import { Store } from '../packages/host/src/store.ts';
import { startService } from '../packages/cli/src/service.ts';
import { main as cliMain } from '../packages/cli/src/main.ts';

const origin = 'http://127.0.0.1:4199';

function makePacket(key = 'policy'): Packet {
  return {
    schemaVersion: 1,
    key,
    project: 'Harbor',
    title: 'History',
    summary: 'Review history',
    outcome: 'Choose a policy',
    changes: [],
    assets: [],
    sources: [],
    documents: [
      {
        id: 'doc',
        title: 'Policy',
        sources: [],
        blocks: [{ id: 'ctx', kind: 'prose', markdown: 'Keep previous versions.' }],
      },
    ],
    questions: [
      {
        id: 'Q7',
        kind: 'single',
        prompt: 'Keep history?',
        why: 'Audit',
        context: 'ctx',
        required: true,
        custom: false,
        options: [
          { value: 'keep', label: 'Keep', consequence: 'Available' },
          { value: 'drop', label: 'Drop', consequence: 'Unavailable' },
        ],
      },
    ],
  };
}

function makeTemp(t: TestContext, prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('26-hour open-review return and 1,799,999/1,800,000 ms grant deadlines on initial, replacement and history links', (t) => {
  const root = makeTemp(t, 'ps-m2-clock-');
  const file = join(root, 'db.sqlite');
  let now = Date.UTC(2026, 11, 22, 0, 0, 0);
  let store = new Store(file, () => now);
  t.after(() => store.close());

  const pkt = makePacket();
  const digest = createHash('sha256')
    .update(canonical({ packet: pkt, blobs: {} }))
    .digest('hex');
  const { review, epoch, revision } = store.open({
    workspace: '/work',
    path: '/work/plan.json',
    packet: pkt,
    blobs: {},
    digest,
  });

  // Initial grant: reject first visit after 26 hours.
  const initialExpired = store.issue(review, origin);
  now += 26 * 3_600_000;
  assert.throws(() => store.exchange(review, origin, initialExpired), { status: 401 });
  assert.equal(store.status(review).closed, 'open');
  assert.equal(store.status(review).head, 1);

  // Initial fresh link: accept at 1,799,999 ms, session 12h lifetime starts at exchange (not issuance).
  const freshAt1799 = store.issue(review, origin);
  now += 1_799_999;
  const session = store.exchange(review, origin, freshAt1799);
  assert.throws(() => store.exchange(review, origin, freshAt1799), { status: 401 });
  // Session must still be valid at 43,199,999 ms after exchange (beyond 12h from grant issuance!).
  now += 43_199_999;
  assert.ok(store.authorize(review, origin, session.bearer, session.requestToken));
  now += 1;
  assert.throws(() => store.authorize(review, origin, session.bearer), { status: 401 });

  // Replacement grant: revokes earlier unused grant; exact 1,800,000 ms fails, separate grant at 1,799,999 ms succeeds.
  const superseded = store.issue(review, origin);
  const replacement1800 = store.issue(review, origin);
  assert.throws(() => store.exchange(review, origin, superseded), { status: 401 });
  now += 1_800_000;
  assert.throws(() => store.exchange(review, origin, replacement1800), { status: 401 });

  const replacement1799 = store.issue(review, origin);
  now += 1_799_999;
  const s2 = store.exchange(review, origin, replacement1799);
  assert.ok(store.authorize(review, origin, s2.bearer));

  // Save a batch with no waiting agent, then end and check history link exact deadlines.
  const batch: Batch = {
    schemaVersion: 1,
    review,
    epoch,
    revision,
    digest,
    batchId: 'B26',
    end: true,
    items: [{ id: 'M26', kind: 'message', note: 'Returned a day later' }],
  };
  const receipt = store.submit(review, batch);
  store.close();
  store = new Store(file, () => now);
  assert.deepEqual(store.receipt(review, 'B26'), receipt);

  const hist1800 = store.issue(review, origin);
  now += 1_800_000;
  assert.throws(() => store.exchange(review, origin, hist1800), { status: 401 });

  const hist1799 = store.issue(review, origin);
  now += 1_799_999;
  const histSession = store.exchange(review, origin, hist1799);
  assert.ok(store.authorize(review, origin, histSession.bearer));
});

test('F02 HTTP cursor expiry (410) resnapshots state cleanly and streams subsequent event once', async (t) => {
  const dir = makeTemp(t, 'ps-f02-w-');
  const root = makeTemp(t, 'ps-f02-s-');
  const file = join(dir, 'review.json');
  const pkt = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
  const batch = JSON.parse(readFileSync('docs/tech/batch.example.json', 'utf8'));
  writeFileSync(file, JSON.stringify(pkt));
  copyFileSync('tests/fixtures/modal.html', join(dir, 'modal.html'));

  const host = await startHost({ root, port: 0 });
  t.after(() => host.close());

  const { review, url } = await host.invoke('open', { workspace: dir, path: file });
  batch.review = review;
  const grant = new URL(url).hash.split('=')[1]!;
  const session = (await (
    await fetch(`${host.origin}/v1/reviews/${review}/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: host.origin },
      body: JSON.stringify({ grant }),
    })
  ).json()) as { bearer: string; requestToken: string };
  const auth = {
    Authorization: `Bearer ${session.bearer}`,
    'X-Proofsheet-Request': session.requestToken,
    'Content-Type': 'application/json',
    Origin: host.origin,
  };

  // Commit B7 (seq 2), ack A7 & N7 (seq 3), mark read through 2 (seq 4), reply to A7 (seq 5).
  assert.equal(
    (
      await fetch(`${host.origin}/v1/reviews/${review}/batches`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify(batch),
      })
    ).status,
    200,
  );
  const { lease } = await host.invoke('claim', { review, owner: 'agent-1' });
  await host.invoke('ack', {
    review,
    lease,
    operationId: 'ack-f02',
    items: [
      { id: 'A7', version: 1 },
      { id: 'N7', version: 1 },
    ],
  });
  assert.equal(
    (
      await fetch(`${host.origin}/v1/reviews/${review}/decisions`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          operationId: 'read-2',
          epoch: 1,
          revision: 1,
          digest: batch.digest,
          kind: 'read',
          through: 2,
        }),
      })
    ).status,
    200,
  );
  await host.invoke('reply', {
    review,
    lease,
    operationId: 'reply-f02',
    input: { text: 'Updated Q7.', items: [{ id: 'A7', version: 2, outcome: 'answered' }] },
  });

  // Stale/expired cursor returns 410 on both /events and /transcript.
  assert.equal(
    (await fetch(`${host.origin}/v1/reviews/${review}/events?after=999`, { headers: auth })).status,
    410,
  );
  assert.equal(
    (await fetch(`${host.origin}/v1/reviews/${review}/transcript?after=999`, { headers: auth })).status,
    410,
  );

  // Full state resnapshot reconstructs answer, two open items, readSeq=2, unreadCount=1 without transcript replay.
  const state = (await (
    await fetch(`${host.origin}/v1/reviews/${review}/state`, { headers: auth })
  ).json()) as any;
  assert.equal(state.cursor, 5);
  assert.equal(state.readSeq, 2);
  assert.equal(state.unreadCount, 1);
  assert.equal(state.questions[0].answer.value.values[0], 'keep');
  assert.deepEqual(
    state.openItems.map((i: any) => [i.id, i.status]),
    [
      ['N7', 'acknowledged'],
      ['M7', 'received'],
    ],
  );

  // Older read position cannot lower readSeq.
  assert.equal(
    (
      await fetch(`${host.origin}/v1/reviews/${review}/decisions`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          operationId: 'read-old',
          epoch: 1,
          revision: 1,
          digest: batch.digest,
          kind: 'read',
          through: 1,
        }),
      })
    ).status,
    200,
  );
  const afterOld = (await (
    await fetch(`${host.origin}/v1/reviews/${review}/state`, { headers: auth })
  ).json()) as any;
  assert.equal(afterOld.readSeq, 2);

  // Commit between reading the state and opening the stream. Resume from the snapshot cursor.
  await host.invoke('reply', {
    review,
    lease,
    operationId: 'during-snapshot',
    input: { text: 'Arrived during resnapshot.', items: [] },
  });
  const gap = (await (
    await fetch(`${host.origin}/v1/reviews/${review}/transcript?after=${afterOld.cursor}`, { headers: auth })
  ).json()) as { entries: { sequence: number }[]; next: number };
  assert.deepEqual(
    gap.entries.map((entry) => entry.sequence),
    [afterOld.cursor + 1],
  );
  // New event arriving while connecting from recovered cursor delivers once.
  const ac = new AbortController();
  const sse = await fetch(`${host.origin}/v1/reviews/${review}/events?after=${gap.next}`, {
    headers: auth,
    signal: ac.signal,
  });
  assert.equal(sse.status, 200);
  const reader = sse.body!.pipeThrough(new TextDecoderStream()).getReader();
  const firstChunk = (await reader.read()).value ?? '';
  assert.match(firstChunk, /: connected/);
  await host.invoke('reply', {
    review,
    lease,
    operationId: 'reply-f02-2',
    input: { text: 'Noted modal.', items: [{ id: 'N7', version: 2, outcome: 'applied', revision: 1 }] },
  });
  const secondChunk = (await reader.read()).value ?? '';
  assert.match(secondChunk, /event: changed/);
  const next = (await (
    await fetch(`${host.origin}/v1/reviews/${review}/transcript?after=${gap.next}`, { headers: auth })
  ).json()) as { entries: { sequence: number }[] };
  assert.deepEqual(
    next.entries.map((entry) => entry.sequence),
    [gap.next + 1],
  );
  ac.abort();
  await reader.cancel().catch(() => {});
});

test('real-process crash windows: SIGKILL service after commit recovers receipt and agent crash after ack recovers unfinished work', async (t) => {
  const dir = makeTemp(t, 'ps-crash-w-');
  const root = makeTemp(t, 'ps-crash-s-');
  const entry = resolve('dist/cli/src/index.js');
  const env = { ...process.env, PROOFSHEET_HOME: root, PROOFSHEET_PORT: '0', PROOFSHEET_PUBLIC_URL: '' };

  const pkt = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
  const batch = JSON.parse(readFileSync('docs/tech/batch.example.json', 'utf8'));
  const file = join(dir, 'review.json');
  writeFileSync(file, JSON.stringify(pkt));
  copyFileSync('tests/fixtures/modal.html', join(dir, 'modal.html'));

  const runCli = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, [entry, '--json', ...args], { env, encoding: 'utf8', timeout: 10000 }),
    ).result;

  const spawnServer = async () => {
    const child = spawn(process.execPath, [entry, 'server', '--json'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let buf = '';
    const ready = await new Promise<{ port: number; origin: string }>((resolveReady, rejectReady) => {
      child.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl >= 0) resolveReady(JSON.parse(buf.slice(0, nl)).result);
      });
      child.once('exit', (code) => rejectReady(new Error(`server exited ${code}`)));
    });
    return { child, ...ready };
  };

  let srv = await spawnServer();
  t.after(async () => {
    try {
      execFileSync(process.execPath, [entry, 'stop'], { env, timeout: 5000 });
    } catch {}
    if (srv.child.exitCode === null && srv.child.signalCode === null) {
      const exited = new Promise((resolve) => srv.child.once('exit', resolve));
      srv.child.kill('SIGKILL');
      await exited;
    }
  });

  const { review, url } = runCli('open', '--no-open', '--', file);
  batch.review = review;
  const grant = new URL(url).hash.split('=')[1]!;
  const session = (await (
    await fetch(`${srv.origin}/v1/reviews/${review}/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.origin },
      body: JSON.stringify({ grant }),
    })
  ).json()) as { bearer: string; requestToken: string };
  const auth = {
    Authorization: `Bearer ${session.bearer}`,
    'X-Proofsheet-Request': session.requestToken,
    'Content-Type': 'application/json',
    Origin: srv.origin,
  };

  // Invalid batch never commits even across SIGKILL.
  const badRes = await fetch(`${srv.origin}/v1/reviews/${review}/batches`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({
      ...batch,
      batchId: 'BAD',
      items: [{ id: 'X', kind: 'comment', question: 'nope', note: 'x' }],
    }),
  });
  assert.equal(badRes.status, 422);

  // Valid batch commits, then SIGKILL service immediately!
  const sentRes = await fetch(`${srv.origin}/v1/reviews/${review}/batches`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify(batch),
  });
  assert.equal(sentRes.status, 200);
  const receipt = await sentRes.json();

  const beforeAck = new Promise((resolve) => srv.child.once('exit', resolve));
  srv.child.kill('SIGKILL');
  await beforeAck;
  const portBeforeAck = srv.port;
  srv = await spawnServer();
  assert.equal(srv.port, portBeforeAck);
  assert.deepEqual(
    runCli('resume', '--review', review).items.map((item: { status: string }) => item.status),
    ['received', 'received', 'received'],
  );
  // Claim and ack A7, then SIGKILL before reply!
  const firstClaim = runCli('claim', '--review', review, '--owner', 'agent-a');
  runCli('ack', '--handle', firstClaim.handle, '--item', 'A7:1');

  const exited = new Promise((r) => srv.child.once('exit', r));
  srv.child.kill('SIGKILL');
  await exited;

  // Restart service on same root -> recovers exact same port, receipt, and acknowledged unfinished item!
  const originalPort = srv.port;
  srv = await spawnServer();
  assert.equal(srv.port, originalPort);
  assert.equal(
    (await fetch(`${srv.origin}/v1/reviews/${review}/receipts/BAD`, { headers: auth })).status,
    404,
  );
  const recovered = await (
    await fetch(`${srv.origin}/v1/reviews/${review}/batches`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify(batch),
    })
  ).json();
  assert.deepEqual(recovered, receipt);

  // Old handle is fenced after restart; new agent claims and sees A7 as acknowledged (unfinished) + N7, M7 received.
  assert.throws(() => runCli('ack', '--handle', firstClaim.handle, '--item', 'N7:1'));
  const resumed = runCli('resume', '--review', review, '--claim', '--owner', 'agent-b');
  assert.deepEqual(
    resumed.items.map((i: any) => [i.id, i.status]),
    [
      ['A7', 'acknowledged'],
      ['N7', 'received'],
      ['M7', 'received'],
    ],
  );
  // Explicit takeover displaces agent-b.
  const taken = runCli('claim', '--review', review, '--owner', 'agent-c', '--takeover');
  assert.throws(() => runCli('ack', '--handle', resumed.handle, '--item', 'N7:1'));
  assert.equal(runCli('ack', '--handle', taken.handle, '--item', 'N7:1').items[0].version, 2);
});

test('T4 end-to-end bounded fake executables: Orca, Paseo, terminal mailbox, nextTurn IPC, timeout cleanup, and live disabled by default', async (t) => {
  const dir = makeTemp(t, 'ps-t4-w-');
  const rootDefault = makeTemp(t, 'ps-t4-def-');
  const rootEnabled = makeTemp(t, 'ps-t4-en-');
  const fakeDir = makeTemp(t, 'ps-t4-bin-');

  const pkt = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
  const batch = JSON.parse(readFileSync('docs/tech/batch.example.json', 'utf8'));
  const file = join(dir, 'review.json');
  writeFileSync(file, JSON.stringify(pkt));
  copyFileSync('tests/fixtures/modal.html', join(dir, 'modal.html'));

  // 1. Default host: live source binding is disabled and fails closed.
  const defaultHost = await startHost({ root: rootDefault, port: 0 });
  t.after(() => defaultHost.close());
  await assert.rejects(defaultHost.invoke('open', { workspace: dir, path: file, bindSource: 'auto' }), {
    status: 403,
    code: 'unverified',
  });
  const openedDef = await defaultHost.invoke('open', { workspace: dir, path: file });
  const grantDef = new URL(openedDef.url).hash.split('=')[1]!;
  const sesDef = (await (
    await fetch(`${defaultHost.origin}/v1/reviews/${openedDef.review}/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: defaultHost.origin },
      body: JSON.stringify({ grant: grantDef }),
    })
  ).json()) as { bearer: string };
  const stDef = (await (
    await fetch(`${defaultHost.origin}/v1/reviews/${openedDef.review}/state`, {
      headers: { Authorization: `Bearer ${sesDef.bearer}` },
    })
  ).json()) as any;
  assert.deepEqual(stDef.recontact, { mode: 'copy', state: 'idle' });

  // 2. Write a real executable fake-provider CLI script controlled via a state file.
  const stateFile = join(fakeDir, 'provider-state.json');
  const logFile = join(fakeDir, 'provider-log.jsonl');
  const pidFile = join(fakeDir, 'hang-child.pid');
  const fakeBin = join(fakeDir, 'fake-provider.mjs');
  writeFileSync(
    fakeBin,
    `#!${process.execPath}
import { readFileSync, appendFileSync, writeFileSync } from 'node:fs';
const state = JSON.parse(readFileSync(${JSON.stringify(stateFile)}, 'utf8'));
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ argv, envKeys: Object.keys(process.env) }) + '\\n');
const isSend = argv.includes('send');
if (isSend && state.hangMs) {
  writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
  setTimeout(() => { console.log(JSON.stringify({ outcome: 'admitted', requestId: 'late-1' })); }, state.hangMs);
} else if (isSend) {
  console.log(JSON.stringify(state.sendReply ?? { outcome: 'admitted', requestId: 'req-42' }));
} else {
  const id = argv[argv.length - 2];
  console.log(JSON.stringify({
    hostId: 'mini-test',
    workspaceId: state.workspaceId,
    providerInstance: state.providerInstance ?? 'daemon-1',
    conversationId: state.overrideId ?? id,
    generation: state.generation ?? 'gen-1',
    label: state.label ?? 'Original Harbor chat',
    state: state.state ?? 'active',
    chat: state.chat ?? 'structured',
    exactRecipient: state.exactRecipient ?? true,
    mailbox: state.mailbox ?? 'mbx-1',
  }));
}
`,
  );
  chmodSync(fakeBin, 0o755);

  const realWork = (await import('node:fs/promises')).realpath(dir);
  const workspaceId = await realWork;
  const setProvider = (patch: Record<string, unknown>) =>
    writeFileSync(stateFile, JSON.stringify({ workspaceId, ...patch }));
  const readLogs = () =>
    readFileSync(logFile, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { argv: string[]; envKeys: string[] });

  const pickupCfg: PickupConfig = {
    hostId: 'mini-test',
    deadlineMs: 300,
    orca: { bin: fakeBin },
    paseo: { bin: fakeBin },
    mailbox: { bin: fakeBin },
    nextTurn: { bin: fakeBin },
  };
  const host = await startHost({ root: rootEnabled, port: 0, pickup: pickupCfg });
  t.after(() => host.close());

  async function pair(review: string, url: string) {
    const grant = new URL(url).hash.split('=')[1]!;
    const ses = (await (
      await fetch(`${host.origin}/v1/reviews/${review}/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: host.origin },
        body: JSON.stringify({ grant }),
      })
    ).json()) as { bearer: string; requestToken: string };
    return {
      Authorization: `Bearer ${ses.bearer}`,
      'X-Proofsheet-Request': ses.requestToken,
      'Content-Type': 'application/json',
      Origin: host.origin,
    };
  }

  // 2a. Orca Chat: bind, two concurrent HTTP reconnects send once, env scrubbed, 429 includes retryAfterMs.
  writeFileSync(logFile, '');
  setProvider({ chat: 'structured' });
  const fOrca = join(dir, 'orca.json');
  writeFileSync(fOrca, JSON.stringify({ ...pkt, key: 'orca-k' }));
  const openedOrca = await host.invoke('open', {
    workspace: dir,
    path: fOrca,
    bindSource: 'orca',
    caller: { orca: { conversationId: 'orca-chat-1' } },
  });
  assert.equal(openedOrca.pickupSkipped, undefined);
  const authOrca = await pair(openedOrca.review, openedOrca.url);

  // An automatic link that fails still saves the review, and says why without naming the chat.
  const strayDir = makeTemp(t, 'ps-t4-stray-');
  const fStray = join(strayDir, 'stray.json');
  writeFileSync(fStray, JSON.stringify({ ...pkt, key: 'stray-k' }));
  copyFileSync('tests/fixtures/modal.html', join(strayDir, 'modal.html'));
  const stray = await host.invoke('open', {
    workspace: strayDir,
    path: fStray,
    bindSource: 'auto',
    bindOptional: true,
    caller: { orca: { conversationId: 'orca-chat-1' }, workspace: dir },
  });
  assert.equal(stray.recontact, undefined);
  assert.equal(stray.pickupSkipped.code, 'workspace');
  assert.doesNotMatch(JSON.stringify(stray.pickupSkipped), /orca-chat-1/);

  // A skipped attempt on an existing review leaves the original notification target intact.
  const repeated = await host.invoke('open', {
    workspace: dir,
    path: fOrca,
    grant: false,
    bindSource: 'auto',
    bindOptional: true,
    caller: { orca: { conversationId: 'orca-chat-2' }, paseo: { conversationId: 'paseo-chat-2' } },
  });
  assert.equal(repeated.review, openedOrca.review);
  assert.equal(repeated.pickupSkipped.code, 'source');
  assert.doesNotMatch(JSON.stringify(repeated.pickupSkipped), /orca-chat-2|paseo-chat-2/);
  const batchResOrca = await fetch(`${host.origin}/v1/reviews/${openedOrca.review}/batches`, {
    method: 'POST',
    headers: authOrca,
    body: JSON.stringify({
      ...batch,
      review: openedOrca.review,
      digest: openedOrca.digest,
      batchId: 'BO1',
      items: [{ id: 'MO1', kind: 'message', note: 'Hi' }],
    }),
  });
  assert.equal(batchResOrca.status, 200);
  const stOrca = (await (
    await fetch(`${host.origin}/v1/reviews/${openedOrca.review}/state`, { headers: authOrca })
  ).json()) as any;
  assert.equal(stOrca.recontact.mode, 'orca');
  assert.equal(stOrca.recontact.binding, openedOrca.recontact.binding);
  assert.equal(stOrca.recontact.eligibleBatchId, 'BO1');
  assert.doesNotMatch(JSON.stringify(stOrca.recontact), /orca-chat-1/);

  const [r1, r2] = await Promise.all([
    fetch(`${host.origin}/v1/reviews/${openedOrca.review}/reconnect`, {
      method: 'POST',
      headers: authOrca,
      body: JSON.stringify({
        operationId: 'rec-1',
        epoch: 1,
        binding: stOrca.recontact.binding,
        batchId: 'BO1',
        confirm: true,
      }),
    }),
    fetch(`${host.origin}/v1/reviews/${openedOrca.review}/reconnect`, {
      method: 'POST',
      headers: authOrca,
      body: JSON.stringify({
        operationId: 'rec-2',
        epoch: 1,
        binding: stOrca.recontact.binding,
        batchId: 'BO1',
        confirm: true,
      }),
    }),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(((await r1.json()) as any).state, 'requested');
  assert.deepEqual(readLogs()[0]!.argv, ['agent', 'show', '--id', 'orca-chat-1', '--json']);
  const orcaSends = readLogs().filter((l) => l.argv.includes('send'));
  assert.equal(orcaSends.length, 1);
  assert.deepEqual(orcaSends[0]!.argv, [
    'agent',
    'send',
    '--id',
    'orca-chat-1',
    '--text',
    `Resume Proofsheet review ${openedOrca.review} on this host and check outstanding feedback.`,
    '--json',
  ]);
  assert.ok(
    orcaSends[0]!.envKeys.every(
      (k) => !/(TOKEN|SECRET|PASSWORD|API_KEY|NODE_OPTIONS|SSH_AUTH_SOCK)/i.test(k),
    ),
  );
  assert.ok(!orcaSends[0]!.envKeys.some((k) => /^(ANTHROPIC|OPENAI|PROOFSHEET)_/i.test(k)));

  // Second batch within 60s returns 429 with retryAfterMs.
  const batchResOrca2 = await fetch(`${host.origin}/v1/reviews/${openedOrca.review}/batches`, {
    method: 'POST',
    headers: authOrca,
    body: JSON.stringify({
      ...batch,
      review: openedOrca.review,
      digest: openedOrca.digest,
      batchId: 'BO2',
      items: [{ id: 'MO2', kind: 'message', note: 'Again' }],
    }),
  });
  assert.equal(batchResOrca2.status, 200);
  const rateRes = await fetch(`${host.origin}/v1/reviews/${openedOrca.review}/reconnect`, {
    method: 'POST',
    headers: authOrca,
    body: JSON.stringify({
      operationId: 'rec-3',
      epoch: 1,
      binding: stOrca.recontact.binding,
      batchId: 'BO2',
      confirm: true,
    }),
  });
  assert.equal(rateRes.status, 429);
  const rateBody = (await rateRes.json()) as any;
  assert.equal(rateBody.retryable, true);
  assert.ok(typeof rateBody.retryAfterMs === 'number' && rateBody.retryAfterMs > 0);

  // 2b. Paseo chat: exact argv with --behavior queue --no-wait --json.
  writeFileSync(logFile, '');
  setProvider({ chat: 'structured' });
  const fPaseo = join(dir, 'paseo.json');
  writeFileSync(fPaseo, JSON.stringify({ ...pkt, key: 'paseo-k' }));
  const openedPaseo = await host.invoke('open', {
    workspace: dir,
    path: fPaseo,
    bindSource: 'paseo',
    caller: { paseo: { conversationId: 'paseo-agent-full-id' } },
  });
  const authPaseo = await pair(openedPaseo.review, openedPaseo.url);
  const batchResPaseo = await fetch(`${host.origin}/v1/reviews/${openedPaseo.review}/batches`, {
    method: 'POST',
    headers: authPaseo,
    body: JSON.stringify({
      ...batch,
      review: openedPaseo.review,
      digest: openedPaseo.digest,
      batchId: 'BP1',
      items: [{ id: 'MP1', kind: 'message', note: 'Paseo' }],
    }),
  });
  assert.equal(batchResPaseo.status, 200);
  const stPaseo = (await (
    await fetch(`${host.origin}/v1/reviews/${openedPaseo.review}/state`, { headers: authPaseo })
  ).json()) as any;
  const resPaseo = await fetch(`${host.origin}/v1/reviews/${openedPaseo.review}/reconnect`, {
    method: 'POST',
    headers: authPaseo,
    body: JSON.stringify({
      operationId: 'rec-p1',
      epoch: 1,
      binding: stPaseo.recontact.binding,
      batchId: 'BP1',
      confirm: true,
    }),
  });
  assert.equal(resPaseo.status, 200);
  const paseoSend = readLogs().find((l) => l.argv.includes('send'))!;
  assert.deepEqual(paseoSend.argv, [
    'send',
    'paseo-agent-full-id',
    '--behavior',
    'queue',
    '--no-wait',
    '--json',
    `Resume Proofsheet review ${openedPaseo.review} on this host and check outstanding feedback.`,
  ]);

  // 2c. Terminal mailbox + timeout kills ONLY its own hanging child process and settles as unknown.
  writeFileSync(logFile, '');
  setProvider({ chat: 'terminal', mailbox: 'agent-box-7', hangMs: 20_000 });
  const fMbx = join(dir, 'mbx.json');
  writeFileSync(fMbx, JSON.stringify({ ...pkt, key: 'mbx-k' }));
  const openedMbx = await host.invoke('open', {
    workspace: dir,
    path: fMbx,
    bindSource: 'terminal',
    caller: { terminal: { conversationId: 'term-mbx-1' } },
  });
  const authMbx = await pair(openedMbx.review, openedMbx.url);
  const batchResMbx = await fetch(`${host.origin}/v1/reviews/${openedMbx.review}/batches`, {
    method: 'POST',
    headers: authMbx,
    body: JSON.stringify({
      ...batch,
      review: openedMbx.review,
      digest: openedMbx.digest,
      batchId: 'BM1',
      items: [{ id: 'MM1', kind: 'message', note: 'Mbx' }],
    }),
  });
  assert.equal(batchResMbx.status, 200);
  const stMbx = (await (
    await fetch(`${host.origin}/v1/reviews/${openedMbx.review}/state`, { headers: authMbx })
  ).json()) as any;
  assert.equal(stMbx.recontact.delivery, 'mailbox');
  const resTimeout = await fetch(`${host.origin}/v1/reviews/${openedMbx.review}/reconnect`, {
    method: 'POST',
    headers: authMbx,
    body: JSON.stringify({
      operationId: 'rec-mbx-timeout',
      epoch: 1,
      binding: stMbx.recontact.binding,
      batchId: 'BM1',
      confirm: true,
    }),
  });
  assert.equal(resTimeout.status, 200);
  assert.equal(((await resTimeout.json()) as any).state, 'unknown');
  // Verify the hanging child was actually terminated by the adapter abort!
  await delay(150);
  const childPid = Number(readFileSync(pidFile, 'utf8').trim());
  assert.throws(() => process.kill(childPid, 0), { code: 'ESRCH' });

  // 2d. Terminal nextTurn: ticket persists across host restart and CLI `pickup --input -` claims via private handle.
  writeFileSync(logFile, '');
  setProvider({ chat: 'terminal', exactRecipient: false });
  const capability = randomBytes(32).toString('base64url');
  const fNext = join(dir, 'next.json');
  writeFileSync(fNext, JSON.stringify({ ...pkt, key: 'next-k' }));
  const openedNext = await host.invoke('open', {
    workspace: dir,
    path: fNext,
    bindSource: 'terminal',
    caller: { terminal: { conversationId: 'term-next-1', capability } },
  });
  const authNext = await pair(openedNext.review, openedNext.url);
  const batchResNext = await fetch(`${host.origin}/v1/reviews/${openedNext.review}/batches`, {
    method: 'POST',
    headers: authNext,
    body: JSON.stringify({
      ...batch,
      review: openedNext.review,
      digest: openedNext.digest,
      batchId: 'BN1',
      items: [{ id: 'MN1', kind: 'message', note: 'NextTurn' }],
    }),
  });
  assert.equal(batchResNext.status, 200);
  const stNext = (await (
    await fetch(`${host.origin}/v1/reviews/${openedNext.review}/state`, { headers: authNext })
  ).json()) as any;
  assert.equal(stNext.recontact.delivery, 'nextTurn');
  const resNext = await fetch(`${host.origin}/v1/reviews/${openedNext.review}/reconnect`, {
    method: 'POST',
    headers: authNext,
    body: JSON.stringify({
      operationId: 'rec-nt-1',
      epoch: 1,
      binding: stNext.recontact.binding,
      batchId: 'BN1',
      confirm: true,
    }),
  });
  assert.equal(((await resNext.json()) as any).state, 'requested');

  // Restart host under real CLI service so we exercise `proofsheet pickup --input -` over real Unix IPC.
  await host.close();
  const svc = await startService({
    root: rootEnabled,
    idleTimeoutMs: 60_000,
    startHost: (o) => startHost({ ...o, pickup: pickupCfg }),
  });
  assert.ok(svc);
  t.after(() => svc.stop());

  const runInProcCli = async (argv: string[], stdinText = '') => {
    let out = '';
    const code = await cliMain([...argv, '--json'], {
      env: { PROOFSHEET_HOME: rootEnabled },
      cwd: dir,
      stdout: (s) => (out += s),
      stderr: () => {},
      stdin: async () => stdinText,
    });
    return { code, out, body: JSON.parse(out) };
  };

  const pickupPayload = {
    epoch: 1,
    binding: stNext.recontact.binding,
    capability,
    conversationId: 'term-next-1',
    generation: 'gen-1',
    claim: 'term-agent',
  };
  const denied = await runInProcCli(
    ['pickup', '--review', openedNext.review, '--input', '-'],
    JSON.stringify({ ...pickupPayload, capability: randomBytes(32).toString('base64url') }),
  );
  assert.equal(denied.code, 3);

  const claimed = await runInProcCli(
    ['pickup', '--review', openedNext.review, '--input', '-'],
    JSON.stringify(pickupPayload),
  );
  assert.equal(claimed.code, 0, claimed.out);
  assert.equal(claimed.body.result.ticket.operationId, 'rec-nt-1');
  assert.match(claimed.body.result.handle, /^h[A-Za-z0-9_-]{24}$/);
  assert.doesNotMatch(claimed.out, /lease/);
  await svc.stop();
});
