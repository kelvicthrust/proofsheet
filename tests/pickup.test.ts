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
