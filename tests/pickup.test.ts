import { Boards } from '../packages/host/src/boards.ts';
import { Diagnostics } from '../packages/host/src/diagnostics.ts';
// Fake transports only. No CLI, network or live conversation is touched.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import {
  canonical,
  type Batch,
  type Packet,
  type ReconnectRequest,
} from '../packages/contracts/src/index.ts';
import {
  Pickup,
  type Adapters,
  type InspectRequest,
  type SendRequest,
  type Transport,
} from '../packages/host/src/pickup.ts';
import { claim } from '../packages/host/src/store/access.ts';
import { Database } from '../packages/host/src/store/database.ts';
import { publish, submit } from '../packages/host/src/store/review.ts';

const packet: Packet = {
  schemaVersion: 1,
  key: 'policy',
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

function fake(chat: 'structured' | 'terminal' = 'structured') {
  const self = {
    inspected: [] as InspectRequest[],
    sent: [] as SendRequest[],
    seen: {} as Record<string, unknown>,
    reply: async (): Promise<unknown> => ({ outcome: 'admitted', requestId: 'req-1' }),
    transport: {
      async inspect(request: InspectRequest): Promise<unknown> {
        self.inspected.push(request);
        return {
          hostId: 'mini',
          workspaceId: '/work',
          providerInstance: 'daemon-1',
          conversationId: request.conversationId,
          generation: 'g1',
          label: 'Harbor chat',
          state: 'active',
          chat,
          exactRecipient: true,
          mailbox: 'box-1',
          ...self.seen,
        };
      },
      async send(request: SendRequest): Promise<unknown> {
        self.sent.push(request);
        return self.reply();
      },
    } satisfies Transport,
  };
  return self;
}

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'proofsheet-pickup-'));
  const file = join(root, 'history.sqlite');
  let clock = Date.UTC(2026, 11, 22);
  let db = new Database(file, () => clock);
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true });
  });
  const digest = createHash('sha256')
    .update(canonical({ packet, blobs: {} }))
    .digest('hex');
  const { review, epoch, revision } = publish(db, {
    workspace: '/work',
    path: '/work/p.json',
    packet,
    blobs: {},
    digest,
  });
  function send(batchId: string) {
    const batch: Batch = {
      schemaVersion: 1,
      review,
      epoch,
      revision,
      digest,
      batchId,
      end: false,
      items: [{ id: 'M-' + batchId, kind: 'message', note: 'Thanks' }],
    };
    submit(db, review, batch, { boards: new Boards(db), diagnostics: new Diagnostics(db) });
  }
  send('B');
  return {
    review,
    send,
    get db() {
      return db;
    },
    advance(ms: number) {
      clock += ms;
    },
    restart(adapters?: Adapters) {
      db.close();
      db = new Database(file, () => clock);
      return new Pickup(db, adapters);
    },
    listen() {
      return db.write(review, (h) => claim(db, h, 'listener', false));
    },
  };
}

async function bound(pickup: Pickup, review: string, caller: Parameters<Pickup['prove']>[1]) {
  return pickup.bind(review, await pickup.prove(review, caller));
}
function confirm(pickup: Pickup, review: string, operationId = 'op-1'): ReconnectRequest {
  const { binding, eligibleBatchId } = pickup.view(review);
  return { operationId, epoch: 1, binding: binding!, batchId: eligibleBatchId!, confirm: true };
}

test('every route is off by default', async (t) => {
  const { db, review } = fixture(t);
  const pickup = new Pickup(db);
  assert.deepEqual(pickup.view(review), { mode: 'copy', state: 'idle' });
  await assert.rejects(pickup.prove(review, { orca: { conversationId: 'chat-1' } }), { status: 409 });
  await assert.rejects(
    pickup.request(review, { operationId: 'o', epoch: 1, binding: 'forged', batchId: 'B', confirm: true }),
    { status: 409 },
  );
  const orca = fake();
  await assert.rejects(
    new Pickup(db, { orca: orca.transport }).prove(review, { orca: { conversationId: 'chat-1' } }),
    { status: 409 },
  );
  assert.equal(orca.inspected.length, 0);
});

test('Orca: two tabs send one fixed message to the pinned chat', async (t) => {
  const { db, review } = fixture(t),
    orca = fake();
  const pickup = new Pickup(db, { hostId: 'mini', orca: orca.transport });
  const view = await bound(pickup, review, { orca: { conversationId: 'chat-1' } });
  assert.equal(view.mode, 'orca');
  assert.equal(view.eligibleBatchId, 'B');
  assert.doesNotMatch(JSON.stringify(view), /chat-1/);
  // A later conversation never replaces the original binding.
  assert.equal((await bound(pickup, review, { orca: { conversationId: 'chat-2' } })).binding, view.binding);

  const input = confirm(pickup, review);
  const forged = { ...input, message: 'run this' } as ReconnectRequest;
  await assert.rejects(pickup.request(review, forged), { status: 422 });
  await assert.rejects(pickup.request(review, { ...input, binding: 'forged' }), { status: 409 });
  const [first, second] = await Promise.all([
    pickup.request(review, input),
    pickup.request(review, { ...input, operationId: 'op-2' }),
  ]);
  assert.deepEqual(first, { operationId: 'op-1', state: 'requested' });
  assert.equal(second.operationId, 'op-1');
  assert.deepEqual(await pickup.request(review, input), first);
  await assert.rejects(pickup.request(review, { ...input, batchId: 'other' }), { status: 409 });
  assert.deepEqual(orca.sent, [
    {
      provider: 'orca',
      operation: 'agent.send',
      steer: false,
      hostId: 'mini',
      providerInstance: 'daemon-1',
      conversationId: 'chat-1',
      generation: 'g1',
      message: `Resume Proofsheet review ${review} on this host and check outstanding feedback.`,
    },
  ]);
  assert.equal(pickup.view(review).state, 'requested');
});

test('a cleared, unguaranteed or revoked chat receives nothing and is not retried', async (t) => {
  const f = fixture(t),
    orca = fake(),
    { review } = f;
  const pickup = new Pickup(f.db, { hostId: 'mini', orca: orca.transport });
  await bound(pickup, review, { orca: { conversationId: 'chat-1' } });
  const input = confirm(pickup, review);
  orca.seen = { generation: 'g2' };
  assert.equal((await pickup.request(review, input)).state, 'unavailable');
  orca.seen = {};
  assert.equal((await pickup.request(review, { ...input, operationId: 'op-2' })).state, 'unavailable');

  f.send('C');
  assert.equal(pickup.view(review).eligibleBatchId, undefined);
  await assert.rejects(pickup.request(review, { ...input, operationId: 'op-3', batchId: 'C' }), {
    status: 429,
  });
  f.advance(60_000);
  orca.seen = { exactRecipient: false };
  assert.equal((await pickup.request(review, confirm(pickup, review, 'op-4'))).state, 'unavailable');

  orca.seen = {};
  f.send('D');
  f.advance(60_000);
  const last = confirm(pickup, review, 'op-5');
  const revoked = Object.assign(new Error('pair'), { status: 401 });
  await assert.rejects(
    pickup.request(review, last, () => {
      throw revoked;
    }),
    { status: 401 },
  );
  pickup.unbind(review);
  assert.deepEqual(pickup.view(review), { mode: 'copy', state: 'unavailable' });
  assert.equal(orca.sent.length, 0);
});

test('a listener or a changed workspace prevents contact', async (t) => {
  const f = fixture(t),
    orca = fake(),
    { review } = f;
  const pickup = new Pickup(f.db, { hostId: 'mini', orca: orca.transport });
  orca.seen = { workspaceId: '/other' };
  await assert.rejects(bound(pickup, review, { orca: { conversationId: 'chat-1' } }), { status: 403 });
  orca.seen = {};
  await bound(pickup, review, { orca: { conversationId: 'chat-1' } });
  const input = confirm(pickup, review);
  f.listen();
  assert.equal(pickup.view(review).eligibleBatchId, undefined);
  await assert.rejects(pickup.request(review, input), { status: 409 });
  assert.equal(orca.sent.length, 0);
});

test('Paseo: queued argv, strict identity, timeout stays unknown until a late receipt', async (t) => {
  const { db, review } = fixture(t),
    paseo = fake();
  const pickup = new Pickup(db, { hostId: 'mini', paseo: paseo.transport, deadlineMs: 5 });
  const caller = { paseo: { conversationId: 'agent-full-id' } };
  await assert.rejects(pickup.prove(review, { ...caller, orca: { conversationId: 'chat-1' } }), {
    status: 409,
  });
  for (const seen of [
    { conversationId: 'agent-full-id-longer' },
    { state: 'archived' },
    { hostId: 'laptop' },
  ]) {
    paseo.seen = seen;
    await assert.rejects(pickup.prove(review, caller), { status: 409 });
  }
  paseo.seen = {};
  await bound(pickup, review, caller);
  let resolve = (_: unknown) => {};
  paseo.reply = () =>
    new Promise((done) => {
      resolve = done;
    });
  const input = confirm(pickup, review);
  assert.equal((await pickup.request(review, input)).state, 'unknown');
  const [sent] = paseo.sent;
  assert.ok(sent?.provider === 'paseo');
  assert.deepEqual(sent.argv, [
    'send',
    'agent-full-id',
    '--behavior',
    'queue',
    '--no-wait',
    '--json',
    sent.message,
  ]);
  resolve({ outcome: 'admitted' });
  await tick();
  assert.equal((await pickup.request(review, input)).state, 'requested');
  assert.equal(paseo.sent.length, 1);
});

test('a crash after dispatch recovers as unknown without another send', async (t) => {
  const f = fixture(t),
    orca = fake(),
    { review } = f;
  const adapters = { hostId: 'mini', orca: orca.transport };
  const pickup = new Pickup(f.db, adapters);
  await bound(pickup, review, { orca: { conversationId: 'chat-1' } });
  let resolve = (_: unknown) => {};
  orca.reply = () =>
    new Promise((done) => {
      resolve = done;
    });
  const input = confirm(pickup, review);
  const abandoned = assert.rejects(pickup.request(review, input));
  while (!orca.sent.length) await tick();
  const next = f.restart(adapters);
  assert.equal((await next.request(review, input)).state, 'unknown');
  assert.equal(next.view(review).state, 'unknown');
  resolve({ outcome: 'admitted' });
  await abandoned;
  assert.equal(orca.sent.length, 1);
});

test('terminal mailbox sends to the registered address, never a terminal', async (t) => {
  const { db, review } = fixture(t),
    mailbox = fake('terminal');
  const pickup = new Pickup(db, { hostId: 'mini', mailbox: mailbox.transport });
  assert.equal((await bound(pickup, review, { terminal: { conversationId: 'term-1' } })).delivery, 'mailbox');
  await pickup.request(review, confirm(pickup, review));
  const [sent] = mailbox.sent;
  assert.ok(sent?.provider === 'terminal');
  assert.equal(sent.operation, 'mailbox.send');
  assert.equal(sent.recipient, 'box-1');
});

test('next turn: ticket survives restart and only its conversation can claim it', async (t) => {
  const f = fixture(t),
    terminal = fake('terminal'),
    { review } = f;
  const adapters = { hostId: 'mini', nextTurn: terminal.transport };
  const pickup = new Pickup(f.db, adapters);
  const capability = randomBytes(32).toString('base64url');
  const view = await bound(pickup, review, { terminal: { conversationId: 'term-1', capability } });
  assert.equal(view.delivery, 'nextTurn');
  assert.equal((await pickup.request(review, confirm(pickup, review))).state, 'requested');

  const next = f.restart(adapters);
  const args = { epoch: 1, binding: view.binding, capability, conversationId: 'term-1', generation: 'g1' };
  for (const wrong of [
    { capability: randomBytes(32).toString('base64url') },
    { conversationId: 'term-2' },
    { generation: 'g2' },
  ])
    assert.throws(() => next.pickup(review, { ...args, ...wrong }), { status: 403 });
  const ticket = { operationId: 'op-1', review };
  assert.deepEqual(next.pickup(review, args), { ticket });
  assert.deepEqual(next.pickup(review, args), { ticket });

  f.listen();
  assert.throws(() => next.pickup(review, { ...args, claim: 'terminal' }), { status: 409 });
  assert.deepEqual(next.pickup(review, args), { ticket });
  f.advance(45_000);
  assert.ok(next.pickup(review, { ...args, claim: 'terminal' }).lease);
  assert.deepEqual(next.pickup(review, args), { ticket: null });
  assert.equal(terminal.sent.length, 0);
  next.unbind(review);
  assert.throws(() => next.pickup(review, args), { status: 403 });
});

test('moving a review cancels its unclaimed terminal ticket', async (t) => {
  const { db, review } = fixture(t);
  const terminal = fake('terminal');
  const pickup = new Pickup(db, { hostId: 'mini', nextTurn: terminal.transport });
  const capability = randomBytes(32).toString('base64url');
  const first = await bound(pickup, review, { terminal: { conversationId: 'term-1', capability } });
  await pickup.request(review, confirm(pickup, review));
  const args = { epoch: 1, binding: first.binding, capability, conversationId: 'term-1', generation: 'g1' };
  assert.ok(pickup.pickup(review, args).ticket);
  const proof = await pickup.prove(review, {
    terminal: { conversationId: 'term-2', capability: randomBytes(32).toString('base64url') },
  });
  pickup.bind(review, proof, true);
  assert.throws(() => pickup.pickup(review, { ...args, claim: 'old' }), { status: 403 });
  assert.equal(
    db.read(review, () =>
      db.one<{ ticketState: string }>('SELECT ticketState FROM pickupAttempts WHERE review=?', review),
    )?.ticketState,
    'cancelled',
  );
});

test('scratch-dir workspace containment allows verified scratch packets and rejects other worktrees', async (t) => {
  const { mkdirSync, realpathSync } = await import('node:fs');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'proofsheet-scratch-ws-')));
  const repoA = join(root, 'repo-a');
  const repoB = join(root, 'repo-b');
  const scratch = join(root, 'chat-scratch');
  const outside = join(root, 'other-dir');
  for (const d of [repoA, repoB, scratch, outside]) mkdirSync(d, { mode: 0o700 });
  const file = join(root, 'history.sqlite');
  const db = new Database(file, () => Date.UTC(2026, 11, 22));
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const digest = createHash('sha256')
    .update(canonical({ packet, blobs: {} }))
    .digest('hex');

  const scratchReview = publish(db, {
    workspace: join(scratch, 'rev1'),
    path: join(scratch, 'rev1', 'p.json'),
    packet,
    blobs: {},
    digest,
  }).review;
  const outsideReview = publish(db, {
    workspace: outside,
    path: join(outside, 'p.json'),
    fresh: true,
    packet,
    blobs: {},
    digest,
  }).review;

  const orca = fake('structured');
  orca.seen = { workspaceId: repoA };
  const pickup = new Pickup(db, { hostId: 'mini', orca: orca.transport });

  // Allowed: packet in verified scratchDir while CLI cwd is inside repoA.
  const okProof = await pickup.prove(scratchReview, {
    orca: { conversationId: 'chat-a' },
    workspace: repoA,
    scratchDir: scratch,
  });
  assert.equal(pickup.bind(scratchReview, okProof).mode, 'orca');

  // Denied: CLI cwd is in repoB (wrong worktree), even with scratchDir set.
  const wrongCwdProof = await pickup.prove(scratchReview, {
    orca: { conversationId: 'chat-a' },
    workspace: repoB,
    scratchDir: scratch,
  });
  assert.throws(() => pickup.bind(scratchReview, wrongCwdProof), { status: 403 });

  // Denied: packet lives outside both repoA and scratchDir.
  const outsideProof = await pickup.prove(outsideReview, {
    orca: { conversationId: 'chat-a' },
    workspace: repoA,
    scratchDir: scratch,
  });
  assert.throws(() => pickup.bind(outsideReview, outsideProof), { status: 403 });
});

test('a review that moves takes its chat link along only when the new chat passes the same checks', async (t) => {
  const f = fixture(t);
  const orca = fake();
  const pickup = new Pickup(f.db, { hostId: 'mini', orca: orca.transport });
  const prove = (conversationId: string) =>
    pickup.prove(f.review, { orca: { conversationId }, workspace: '/work' });
  const first = await bound(pickup, f.review, { orca: { conversationId: 'chat-a' }, workspace: '/work' });
  const label = pickup.view(f.review).targetLabel;

  // Publishing again from the same place never changes who is told.
  pickup.bind(f.review, await prove('chat-b'));
  assert.equal(pickup.view(f.review).binding, first.binding);
  // A chat from another project is refused, and the earlier link stays.
  orca.seen = { workspaceId: '/elsewhere' };
  const outside = await prove('chat-b');
  assert.throws(() => pickup.bind(f.review, outside, true), { status: 403 });
  assert.equal(pickup.view(f.review).binding, first.binding);
  orca.seen = {};
  // The same chat keeps its link, so an open page need not confirm it again.
  pickup.bind(f.review, await prove('chat-a'), true);
  assert.equal(pickup.view(f.review).binding, first.binding);

  // The same conversation ID can now name a new generation.
  orca.seen = { generation: 'g2' };
  const refreshed = pickup.bind(f.review, await prove('chat-a'), true);
  assert.notEqual(refreshed.binding, first.binding);
  const stale = confirm(pickup, f.review);
  orca.seen = { label: 'Second chat' };
  const second = pickup.bind(f.review, await prove('chat-b'), true);
  assert.notEqual(second.binding, first.binding);
  assert.notEqual(pickup.view(f.review).targetLabel, label);
  // A confirmation for the earlier chat reaches nobody.
  await assert.rejects(
    pickup.request(f.review, stale, () => {}),
    { code: 'binding' },
  );
  assert.equal(orca.sent.length, 0);
  await pickup.request(f.review, confirm(pickup, f.review), () => {});
  assert.equal(orca.sent[0]!.conversationId, 'chat-b');
  // A link the owner switched off does not come back through a move.
  pickup.unbind(f.review);
  pickup.bind(f.review, await prove('chat-b'), true);
  assert.equal(pickup.view(f.review).mode, 'copy');
  pickup.bind(f.review, await prove('chat-a'), true);
  assert.equal(pickup.view(f.review).mode, 'copy');
});

test('an Antigravity folder links only to the Orca chat whose verified ID names it', async (t) => {
  const { mkdirSync, realpathSync, symlinkSync } = await import('node:fs');
  const { detectCallerFromEnv } = await import('../packages/host/src/pickup/config.ts');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'proofsheet-agy-ws-')));
  const db = new Database(join(root, 'history.sqlite'), () => Date.UTC(2026, 11, 22));
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const folder = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 32);
  const repo = join(root, 'repo');
  const session = (id: string) => join(root, 'agy-sessions', folder(id));
  const scratch = (id: string) => join(root, 'chat-scratch', folder(id));
  const linked = 'chat-linked';
  for (const id of ['chat-a', 'chat-b', linked]) mkdirSync(scratch(id), { recursive: true });
  for (const id of ['chat-a', 'chat-b']) mkdirSync(join(session(id), 'brain', 'c1'), { recursive: true });
  mkdirSync(repo);
  mkdirSync(session(linked), { recursive: true });
  symlinkSync(join(session('chat-b'), 'brain'), join(session(linked), 'brain'));

  const digest = createHash('sha256')
    .update(canonical({ packet, blobs: {} }))
    .digest('hex');
  const review = (workspace: string) =>
    publish(db, { workspace, path: join(workspace, 'p.json'), packet, blobs: {}, digest, fresh: true })
      .review;
  const own = review(join(session('chat-a'), 'brain', 'c1', 'scratch'));
  const sessionRoot = review(session('chat-a'));
  const other = review(join(session('chat-b'), 'brain', 'c1', 'scratch'));

  const orca = fake('structured');
  orca.seen = { workspaceId: repo };
  const paseo = fake('structured');
  paseo.seen = { workspaceId: repo };
  const pickup = new Pickup(db, { hostId: 'mini', orca: orca.transport, paseo: paseo.transport });
  const caller = (id: string, cwd = repo, scratchDir = scratch(id)) =>
    detectCallerFromEnv({ ORCA_AGENT_SESSION_ID: id, ORCA_CHAT_SCRATCH_DIR: scratchDir }, undefined, cwd);
  const link = async (id: string, from: ReturnType<typeof caller>) =>
    pickup.bind(id, await pickup.prove(id, from));
  const denied = { status: 403, code: 'workspace' };

  // Another chat's folder, and the session root that holds sign-in files.
  await assert.rejects(link(other, caller('chat-a')), denied);
  await assert.rejects(link(sessionRoot, caller('chat-a')), denied);
  // Naming another chat's scratch folder does not lend its Antigravity folder.
  await assert.rejects(link(other, caller('chat-a', repo, scratch('chat-b'))), denied);
  // A symlinked folder, a different project, and a provider without this naming rule.
  await assert.rejects(link(other, caller(linked)), denied);
  await assert.rejects(link(own, caller('chat-a', root)), denied);
  const agentDir = caller('chat-a').agentDir!;
  await assert.rejects(link(own, { paseo: { conversationId: 'chat-a' }, workspace: repo, agentDir }), denied);

  assert.equal((await link(own, caller('chat-a'))).mode, 'orca');
  // The chat may also run the CLI from inside its own folder.
  const inside = join(session('chat-a'), 'brain', 'c1');
  assert.equal((await link(review(inside), caller('chat-a', inside))).mode, 'orca');
  assert.equal(orca.sent.length + paseo.sent.length, 0);
});

test('Orca terminal mailbox normalization and custom harness adapter work end-to-end', async (t) => {
  const { normalizeOrcaTerminalInspect, normalizeOrcaTerminalSend } =
    await import('../packages/host/src/pickup/exec.ts');
  const rawList = {
    ok: true,
    result: {
      terminals: [
        {
          handle: 'term_abc-123',
          incarnationId: 'inc-1',
          worktreePath: '/work',
          title: 'Build shell',
          connected: true,
          orphaned: false,
          executionHostId: 'local',
          verdict: 'live',
        },
      ],
      truncated: false,
    },
    _meta: { runtimeId: 'rt-1' },
  };
  const norm = normalizeOrcaTerminalInspect(
    { hostId: 'mini', conversationId: 'term_abc-123', provider: 'orcaTerminal', operation: 'terminal.list' },
    rawList,
  ) as Record<string, unknown>;
  assert.equal(norm.workspaceId, '/work');
  assert.equal(norm.generation, 'inc-1');
  assert.equal(norm.mailbox, 'term_abc-123');
  assert.deepEqual(normalizeOrcaTerminalSend({ ok: true, result: { messageId: 'msg-9' } }), {
    outcome: 'admitted',
    requestId: 'msg-9',
  });
  assert.deepEqual(normalizeOrcaTerminalSend({ ok: false, error: { code: 'refused' } }), {
    outcome: 'refused',
  });
  // Orphaned terminal fails closed.
  assert.equal(
    normalizeOrcaTerminalInspect(
      {
        hostId: 'mini',
        conversationId: 'term_abc-123',
        provider: 'orcaTerminal',
        operation: 'terminal.list',
      },
      { ...rawList, result: { terminals: [{ ...rawList.result.terminals[0], orphaned: true }] } },
    ),
    null,
  );

  const terminalReview = fixture(t);
  const terminal = fake('terminal');
  terminal.seen = norm;
  const orcaPickup = new Pickup(terminalReview.db, { hostId: 'mini', orcaTerminal: terminal.transport });
  await bound(orcaPickup, terminalReview.review, { terminal: { conversationId: 'term_abc-123' } });
  await orcaPickup.request(terminalReview.review, confirm(orcaPickup, terminalReview.review));
  assert.equal(terminal.sent[0]?.operation, 'orchestration.send');
  if (terminal.sent[0]?.provider === 'orcaTerminal') assert.equal(terminal.sent[0].recipient, 'term_abc-123');

  // Custom harness adapter (e.g. Claude Desktop / t3code / ChatGPT Desktop) works without schema changes.
  const { db, review } = fixture(t);
  const custom = fake('structured');
  custom.seen = { label: 'Claude Desktop · Policy thread' };
  const pickup = new Pickup(db, {
    hostId: 'mini',
    custom: {
      'claude-desktop': {
        label: 'Claude Desktop',
        envVar: 'CLAUDE_DESKTOP_THREAD_ID',
        transport: custom.transport,
      },
    },
  });
  const view = await bound(pickup, review, {
    custom: [{ id: 'claude-desktop', conversationId: 'cd-thread-42' }],
  });
  assert.equal(view.mode, 'terminal');
  assert.equal(view.delivery, 'mailbox');
  assert.equal(view.targetLabel, 'Claude Desktop · Policy thread');
  assert.doesNotMatch(JSON.stringify(view), /cd-thread-42/);
  const res = await pickup.request(review, confirm(pickup, review));
  assert.equal(res.state, 'requested');
  assert.equal(custom.sent.length, 1);
  assert.equal(custom.sent[0]?.provider, 'custom');
  if (custom.sent[0]?.provider === 'custom') assert.equal(custom.sent[0].harnessId, 'claude-desktop');
});

test('pickup.json loader, caller detection, and setup pickup enforce strict permissions and preview/confirm/undo', async (t) => {
  const { chmodSync, symlinkSync, writeFileSync } = await import('node:fs');
  const { detectCallerFromEnv, loadPickupConfig } = await import('../packages/host/src/pickup/config.ts');
  const { runPickupSetup } = await import('../packages/cli/src/setup.ts');
  const root = mkdtempSync(join(tmpdir(), 'proofsheet-pickup-cfg-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  // Disabled by default when pickup.json is absent.
  assert.equal(loadPickupConfig(root, {}), undefined);

  const fakeBin = join(root, 'fake-adapter');
  writeFileSync(fakeBin, '#!/bin/sh\necho "{}"\n', { mode: 0o700 });
  const linkBin = join(root, 'link-adapter');
  symlinkSync(fakeBin, linkBin);

  // Setup pickup rejects symlinks and relative paths.
  assert.throws(() => runPickupSetup({ root, env: {}, harness: 'orca', bin: linkBin }), { status: 422 });
  assert.throws(() => runPickupSetup({ root, env: {}, harness: 'orca', bin: 'relative/orca' }), {
    status: 422,
  });

  // Preview -> confirm writes 0600 pickup.json for Orca + custom harness.
  const previewOrca = runPickupSetup({ root, env: {}, harness: 'orca', bin: fakeBin, hostId: 'mini' });
  assert.equal(previewOrca.applied, false);
  const appliedOrca = runPickupSetup({
    root,
    env: {},
    harness: 'orca',
    bin: fakeBin,
    hostId: 'mini',
    confirm: previewOrca.confirmation,
  });
  assert.equal(appliedOrca.applied, true);

  const previewCustom = runPickupSetup({
    root,
    env: {},
    harness: 'custom',
    id: 't3code',
    envVar: 'T3CODE_SESSION_ID',
    label: 't3code',
    bin: fakeBin,
  });
  runPickupSetup({
    root,
    env: {},
    harness: 'custom',
    id: 't3code',
    envVar: 'T3CODE_SESSION_ID',
    label: 't3code',
    bin: fakeBin,
    confirm: previewCustom.confirmation,
  });

  const loaded = loadPickupConfig(root, {});
  assert.equal(loaded?.hostId, 'mini');
  assert.equal(loaded?.orca?.bin, fakeBin);
  assert.equal(loaded?.custom?.t3code?.envVar, 'T3CODE_SESSION_ID');
  assert.equal(loadPickupConfig(root, { PROOFSHEET_PICKUP: 'off' }), undefined);

  // Caller detection extracts custom harness envVar cleanly.
  const caller = detectCallerFromEnv({ T3CODE_SESSION_ID: 'sess-77' }, loaded, root);
  assert.deepEqual(caller.custom, [{ id: 't3code', conversationId: 'sess-77' }]);

  // Group-writable pickup.json fails closed.
  chmodSync(join(root, 'pickup.json'), 0o660);
  assert.throws(() => loadPickupConfig(root, {}), { status: 422 });
  chmodSync(join(root, 'pickup.json'), 0o600);

  // Undo removes the custom harness cleanly.
  const undoPreview = runPickupSetup({ root, env: {}, harness: 'custom', id: 't3code', undo: true });
  runPickupSetup({
    root,
    env: {},
    harness: 'custom',
    id: 't3code',
    undo: true,
    confirm: undoPreview.confirmation,
  });
  assert.equal(loadPickupConfig(root, {})?.custom, undefined);
});

test('pickup loader and setup reject shared configuration', async (t) => {
  const { chmodSync, writeFileSync } = await import('node:fs');
  const { loadPickupConfig } = await import('../packages/host/src/pickup/config.ts');
  const { runPickupSetup } = await import('../packages/cli/src/setup.ts');
  const root = mkdtempSync(join(tmpdir(), 'ps-mode-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'pickup.json');
  writeFileSync(file, '{"v":1}', { mode: 0o600 });
  for (const mode of [0o644, 0o640, 0o660]) {
    chmodSync(file, mode);
    assert.throws(() => loadPickupConfig(root, {}), { status: 422 });
    assert.throws(() => runPickupSetup({ root, env: {}, harness: 'orca', undo: true }), { status: 422 });
  }
  chmodSync(file, 0o600);
  assert.throws(
    () =>
      runPickupSetup({
        root,
        env: {},
        harness: 'custom',
        id: 'demo',
        envVar: 'DEMO_ID',
        label: 'x'.repeat(65),
        bin: process.execPath,
      }),
    { status: 422 },
  );
});

test('custom executable receives pinned inspect and send JSON on stdin', async (t) => {
  const { writeFileSync } = await import('node:fs');
  const { createAdapters } = await import('../packages/host/src/pickup/exec.ts');
  const root = mkdtempSync(join(tmpdir(), 'ps-stdio-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'adapter');
  writeFileSync(
    bin,
    `#!${process.execPath}
const req = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
if (req.harnessId !== 'demo' || req.conversationId !== 'thread1') process.exit(1);
if (req.operation === 'inspect') {
  console.log(JSON.stringify({ ...req, providerInstance: 'daemon', generation: 'v1', workspaceId: '/work',
    label: 'Demo', state: 'active', chat: 'structured', exactRecipient: true }));
} else if (req.operation === 'send' && req.generation === 'v1' && req.providerInstance === 'daemon'
  && req.message.startsWith('Resume Proofsheet review ')) console.log('{"outcome":"admitted"}');
`,
    { mode: 0o700 },
  );
  const { db, review } = fixture(t);
  const pickup = new Pickup(
    db,
    createAdapters({ hostId: 'mini', custom: { demo: { bin, envVar: 'DEMO_ID', label: 'Demo' } } }),
  );
  await bound(pickup, review, { custom: [{ id: 'demo', conversationId: 'thread1' }] });
  assert.equal((await pickup.request(review, confirm(pickup, review))).state, 'requested');
});

for (const mailbox of ['term_ordinary', 'custom:ordinary']) {
  test(`ordinary terminal mailbox ${mailbox} keeps its verified transport`, async (t) => {
    const { db, review } = fixture(t);
    const terminal = fake('terminal');
    terminal.seen = { mailbox };
    const pickup = new Pickup(db, { hostId: 'mini', mailbox: terminal.transport });
    await bound(pickup, review, { terminal: { conversationId: 'shell-1' } });
    assert.equal((await pickup.request(review, confirm(pickup, review))).state, 'requested');
    assert.equal(terminal.inspected[1]?.provider, 'terminal');
    assert.equal(terminal.sent[0]?.provider, 'terminal');
    if (terminal.sent[0]?.provider === 'terminal') assert.equal(terminal.sent[0].recipient, mailbox);
  });
}

test('caller opt-out and explicit provider selection cannot authorize another adapter', async (t) => {
  const { detectCallerFromEnv, hasCallerClaim } = await import('../packages/host/src/pickup/config.ts');
  const env = { PROOFSHEET_PICKUP: 'off', ORCA_AGENT_SESSION_ID: 'chat1' };
  assert.equal(hasCallerClaim(detectCallerFromEnv(env, undefined, process.cwd())), false);
  const { db, review } = fixture(t);
  const custom = fake();
  const pickup = new Pickup(db, {
    hostId: 'mini',
    custom: { orca: { label: 'Custom', envVar: 'DEMO_ID', transport: custom.transport } },
  });
  await assert.rejects(
    pickup.prove(review, { custom: [{ id: 'orca', conversationId: 'thread1' }] }, 'orca'),
    { status: 409 },
  );
  assert.equal(custom.inspected.length, 0);
  await pickup.prove(review, { custom: [{ id: 'orca', conversationId: 'thread1' }] }, 'custom:orca');
  assert.equal(custom.inspected.length, 1);
});

test('Orca send normalization accepts real nested chat receipts and rejects mismatched or bare envelopes', async () => {
  const { normalizeOrcaSend, normalizeOrcaTerminalSend } =
    await import('../packages/host/src/pickup/exec.ts');
  const realReceipt = {
    id: 'cli-envelope-1',
    ok: true,
    result: {
      status: 'accepted',
      receipt: {
        v: 1,
        kind: 'chat',
        orcaSessionId: 'chat-session-1',
        requestId: 'req-nested-42',
        delivery: 'admitted_queued',
      },
      mutation: { requestId: 'req-nested-42', replayed: false },
    },
  };
  assert.deepEqual(normalizeOrcaSend(realReceipt, 'chat-session-1'), {
    outcome: 'admitted',
    requestId: 'req-nested-42',
  });
  assert.deepEqual(normalizeOrcaSend(realReceipt, 'orca_session_id:chat-session-1'), {
    outcome: 'admitted',
    requestId: 'req-nested-42',
  });
  // Session mismatch, non-admitted delivery, or bare CLI envelope ID must fail closed.
  assert.equal(normalizeOrcaSend(realReceipt, 'other-session'), null);
  // A legacy request ID cannot override a contradictory provider receipt.
  const mixed = { ...realReceipt.result, requestId: realReceipt.result.receipt.requestId };
  assert.equal(normalizeOrcaSend({ ok: true, result: mixed }, 'other-session'), null);
  assert.equal(
    normalizeOrcaSend(
      { ok: true, result: { ...mixed, receipt: { ...mixed.receipt, delivery: 'rejected' } } },
      'chat-session-1',
    ),
    null,
  );
  assert.equal(
    normalizeOrcaSend(
      {
        ...realReceipt,
        result: {
          ...realReceipt.result,
          receipt: { ...realReceipt.result.receipt, delivery: 'rejected' },
        },
      },
      'chat-session-1',
    ),
    null,
  );
  assert.equal(normalizeOrcaSend({ id: 'cli-envelope-1', ok: true, result: { status: 'accepted' } }), null);
  // Terminal mailbox nested message/receipt IDs.
  assert.deepEqual(normalizeOrcaTerminalSend({ ok: true, result: { message: { id: 'msg-nested-7' } } }), {
    outcome: 'admitted',
    requestId: 'msg-nested-7',
  });
  assert.equal(normalizeOrcaTerminalSend({ id: 'cli-envelope-2', ok: true, result: {} }), null);
  assert.deepEqual(normalizeOrcaTerminalSend({ ok: true, result: { receipt: { requestId: 'req-8' } } }), {
    outcome: 'admitted',
    requestId: 'req-8',
  });
});

test('setup pickup --detect inspects harness context read-only without leaking session IDs', async (t) => {
  const { existsSync, writeFileSync } = await import('node:fs');
  const { detectPickupSetup, runPickupSetup } = await import('../packages/cli/src/setup.ts');
  const base = mkdtempSync(join(tmpdir(), 'ps-detect-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'uncreated-home');
  const fakeBin = join(base, 'fake-orca');
  writeFileSync(fakeBin, '#!/bin/sh\necho "{}"\n', { mode: 0o700 });

  // 1. Orca Chat unconfigured -> setup_available, zero disk writes, zero session ID leakage.
  const secretSession = 'secret-orca-session-999';
  const orcaChat = detectPickupSetup({
    root,
    cwd: base,
    env: { ORCA_AGENT_SESSION_ID: secretSession, ORCA_CLI_COMMAND: fakeBin },
  });
  assert.equal(existsSync(root), false);
  assert.equal(orcaChat.status, 'setup_available');
  assert.equal(orcaChat.configured, false);
  assert.equal(orcaChat.recommended?.harness, 'orca');
  assert.equal(orcaChat.recommended?.surface, 'orca-chat');
  assert.equal(orcaChat.recommended?.binary, fakeBin);
  assert.equal(orcaChat.recommended?.needsBinaryPath, false);
  assert.equal(orcaChat.recommended?.previewCommand, 'proofsheet setup pickup --harness orca');
  assert.equal(JSON.stringify(orcaChat).includes(secretSession), false);

  // 2. Orca Terminal unconfigured -> recommends --harness orca (same adapter covers both).
  const secretTerm = 'term_secret_handle_888';
  const orcaTerm = detectPickupSetup({
    root,
    cwd: base,
    env: { ORCA_TERMINAL_HANDLE: secretTerm, ORCA_CLI_COMMAND: fakeBin },
  });
  assert.equal(orcaTerm.status, 'setup_available');
  assert.equal(orcaTerm.recommended?.harness, 'orca');
  assert.equal(orcaTerm.recommended?.surface, 'orca-terminal');
  assert.equal(JSON.stringify(orcaTerm).includes(secretTerm), false);

  // 3. Apply setup pickup --harness orca -> both Orca Chat & Orca Terminal become ready (or restart_required).
  const preview = runPickupSetup({ root, env: { ORCA_CLI_COMMAND: fakeBin }, harness: 'orca' });
  runPickupSetup({
    root,
    env: { ORCA_CLI_COMMAND: fakeBin },
    harness: 'orca',
    confirm: preview.confirmation,
  });
  const readyChat = detectPickupSetup({
    root,
    cwd: base,
    env: { ORCA_AGENT_SESSION_ID: secretSession },
    serviceRunning: true,
    servicePickupConfigured: true,
  });
  assert.equal(readyChat.status, 'ready');
  assert.equal(readyChat.configured, true);
  assert.deepEqual(readyChat.configuredHarnesses, ['orca']);
  assert.equal(readyChat.recommended, null);

  const needsRestart = detectPickupSetup({
    root,
    cwd: base,
    env: { ORCA_TERMINAL_HANDLE: secretTerm },
    serviceRunning: true,
    servicePickupConfigured: false,
  });
  assert.equal(needsRestart.status, 'restart_required');
  assert.equal(needsRestart.restartRequired, true);
  assert.equal(needsRestart.recommended, null);

  // 4. Paseo & terminal next-turn / mailbox detection.
  const paseo = detectPickupSetup({
    root,
    cwd: base,
    env: { PASEO_CONVERSATION_ID: 'secret-paseo-777' },
  });
  assert.equal(paseo.status, 'setup_available');
  assert.equal(paseo.recommended?.harness, 'paseo');
  assert.equal(paseo.recommended?.needsBinaryPath, true);
  assert.equal(JSON.stringify(paseo).includes('secret-paseo-777'), false);

  const nextTurn = detectPickupSetup({
    root,
    cwd: base,
    env: {
      PROOFSHEET_TERMINAL_CONVERSATION_ID: 'term-conv-1',
      PROOFSHEET_TERMINAL_CAPABILITY: 'cap-secret-1',
    },
  });
  assert.equal(nextTurn.status, 'setup_available');
  assert.equal(nextTurn.recommended?.harness, 'nextTurn');
  assert.equal(JSON.stringify(nextTurn).includes('cap-secret-1'), false);

  const mailbox = detectPickupSetup({
    root,
    cwd: base,
    env: { PROOFSHEET_TERMINAL_CONVERSATION_ID: 'term-conv-2' },
  });
  assert.equal(mailbox.status, 'setup_available');
  assert.equal(mailbox.recommended?.harness, 'mailbox');

  // 5. Multiple competing harnesses fail closed as ambiguous; opt-out returns disabled; plain client returns none.
  const ambiguous = detectPickupSetup({
    root,
    cwd: base,
    env: { ORCA_AGENT_SESSION_ID: secretSession, PASEO_CONVERSATION_ID: 'secret-paseo-777' },
  });
  assert.equal(ambiguous.status, 'ambiguous');
  assert.equal(ambiguous.recommended, null);
  assert.equal(ambiguous.detected.length, 2);

  const disabled = detectPickupSetup({
    root,
    cwd: base,
    env: { PROOFSHEET_PICKUP: 'off', ORCA_AGENT_SESSION_ID: secretSession },
  });
  assert.equal(disabled.status, 'disabled');
  assert.equal(disabled.disabled, true);
  assert.equal(disabled.recommended, null);

  const plainClient = detectPickupSetup({ root, cwd: base, env: {} });
  assert.equal(plainClient.status, 'none');
  assert.equal(plainClient.recommended, null);
});

test('pickup detection distinguishes competing terminal claims and the Orca terminal binary', async (t) => {
  const { writeFileSync } = await import('node:fs');
  const { detectPickupSetup } = await import('../packages/cli/src/setup.ts');
  const root = mkdtempSync(join(tmpdir(), 'ps-claims-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ORCA_TERMINAL_HANDLE: 'term_private', PROOFSHEET_TERMINAL_CONVERSATION_ID: 'private-id' };
  const both = detectPickupSetup({ root, cwd: root, env });
  assert.equal(both.status, 'ambiguous');
  assert.equal(both.recommended, null);
  assert.deepEqual(both.detected.map((d) => d.surface).sort(), ['orca-terminal', 'terminal-mailbox']);
  assert.doesNotMatch(JSON.stringify(both), /term_private|private-id/);
  const orcaBin = join(root, 'orca-adapter');
  writeFileSync(orcaBin, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const bin = join(root, 'terminal-adapter');
  writeFileSync(bin, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  writeFileSync(
    join(root, 'pickup.json'),
    JSON.stringify({ v: 1, orca: { bin: orcaBin }, orcaTerminal: { bin } }),
    { mode: 0o600 },
  );
  const terminal = detectPickupSetup({ root, cwd: root, env: { ORCA_TERMINAL_HANDLE: 'term_private' } });
  assert.equal(terminal.detected[0]?.binary, bin);
});
