import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { canonical, type Batch, type Item, type Packet } from '../packages/contracts/src/index.ts';
import { Store } from '../packages/host/src/store.ts';

const origin = 'http://127.0.0.1:8000';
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
    {
      id: 'ok',
      kind: 'approval',
      scope: 'policy',
      covers: ['doc'],
      requires: [],
      prompt: 'Approve?',
      why: 'Confirm',
      context: 'ctx',
      required: false,
    },
  ],
};
function source(p = packet) {
  const digest = createHash('sha256')
    .update(canonical({ packet: p, blobs: {} }))
    .digest('hex');
  return { workspace: '/work', path: '/work/- 明.json', packet: p, blobs: {}, digest };
}
const answer: Item = {
  id: 'A',
  kind: 'answer',
  question: 'Q7',
  version: 0,
  answer: { kind: 'choice', values: ['keep'] },
  note: 'Keep five',
};
const message: Item = { id: 'M', kind: 'message', note: 'Thanks' };
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'proofsheet-store-'));
  const file = join(root, 'history.sqlite');
  let clock = Date.UTC(2026, 11, 22);
  const create = () => new Store(file, () => clock);
  let store = create();
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true });
  });
  const { review, digest, epoch, revision } = store.open(source());
  const guard = { epoch, revision, digest };
  const batch: Batch = {
    schemaVersion: 1,
    review,
    ...guard,
    batchId: 'B',
    end: false,
    items: [answer, message],
  };
  function pair() {
    const session = store.exchange(review, origin, store.issue(review, origin));
    return store.authorize(review, origin, session.bearer, session.requestToken);
  }
  return {
    store,
    review,
    batch,
    guard,
    pair,
    file,
    advance: (ms: number) => {
      clock += ms;
    },
    restart() {
      store.close();
      store = create();
      return store;
    },
  };
}

test('origin, review, replacement and exact deadlines fence links and sessions', (t) => {
  const { store: s, review: r, advance, file } = fixture(t);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const other = s.open({ ...source(), workspace: '/other', path: '/other/- 明.json', fresh: true }).review;
  const first = s.issue(r, origin);
  advance(1_800_000);
  assert.throws(() => s.exchange(r, origin, first), { status: 401 });
  const old = s.issue(r, origin);
  const grant = s.issue(r, origin);
  assert.throws(() => s.exchange(r, origin, old), { status: 401 });
  assert.throws(() => s.exchange(other, origin, grant), { status: 401 });
  assert.throws(() => s.exchange(r, origin + '1', grant), { status: 401 });
  advance(1_799_999);
  const { bearer, requestToken } = s.exchange(r, origin, grant);
  assert.throws(() => s.exchange(r, origin, grant), { status: 401, code: 'used' });
  assert.throws(() => s.exchange(r, origin, old), { status: 401, code: 'pair' });
  assert.throws(() => s.exchange(r, origin, 'A'.repeat(43)), { status: 401, code: 'pair' });
  assert.throws(() => s.exchange(other, origin, grant), { status: 401, code: 'pair' });
  assert.throws(() => s.exchange(r, origin + '1', grant), { status: 401, code: 'pair' });
  assert.throws(() => s.authorize(other, origin, bearer), { status: 401 });
  assert.throws(() => s.authorize(r, origin + '1', bearer), { status: 401 });
  assert.throws(() => s.authorize(r, origin, bearer, 'invalid'), { status: 403 });
  advance(43_199_999);
  assert.ok(s.authorize(r, origin, bearer, requestToken));
  advance(1);
  assert.throws(() => s.authorize(r, origin, bearer), { status: 401 });
});

test('lost final receipt survives restart, closure and a new epoch', (t) => {
  const { store: s, review: r, batch, restart, advance } = fixture(t);
  const final = { ...batch, end: true };
  const unused = s.issue(r, origin);
  const receipt = s.submit(r, final);
  assert.throws(() => s.exchange(r, origin, unused), { status: 401 });
  assert.deepEqual(
    s.transcript(r).entries.map((e) => e.kind),
    ['revision', 'batch', 'closure'],
  );
  assert.throws(() => s.submit(r, batch), { status: 409 });
  assert.throws(() => s.submit(r, { ...batch, batchId: 'C' }), { status: 410 });
  const id = s.serviceId;
  advance(26 * 3_600_000);
  const db = restart();
  assert.equal(db.serviceId, id);
  assert.deepEqual(db.submit(r, final), receipt);
  assert.deepEqual(db.receipt(r, 'B'), receipt);
  assert.equal(db.resume(r).items.length, 2);
  assert.equal(db.status(r).closed, 'owner');
  const history = db.exchange(r, origin, db.issue(r, origin));
  const lease = db.claim(r, 'drain');
  db.ack(r, lease, 'ack', [{ id: 'A', version: 1 }]);
  db.reply(r, lease, 'done', { text: 'Done', items: [{ id: 'A', version: 2, outcome: 'answered' }] });
  assert.equal(db.resume(r).items.length, 1);
  assert.equal(db.open({ ...source(), base: 1, reopen: true, lease }).epoch, 2);
  assert.throws(() => db.authorize(r, origin, history.bearer), { status: 401 });
  assert.throws(() => db.renew(r, lease), { status: 409 });
  assert.deepEqual(db.submit(r, final), receipt);
});

test('invalid batch rolls back, context edits carry answered questions while question changes reset, identical retry ignores later head', (t) => {
  const { store: s, review: r, batch, pair } = fixture(t);
  assert.throws(
    () =>
      s.submit(r, {
        ...batch,
        items: [answer, { kind: 'comment', id: 'bad', question: 'unknown', note: 'No' }],
      }),
    { status: 422 },
  );
  assert.throws(() => s.receipt(r, 'B'), { status: 404 });
  assert.equal(s.state(r).version, 1);
  const receipt = s.submit(r, batch);
  const updated = source({ ...packet, title: 'Revised' });
  assert.throws(() => s.open(updated), { status: 409 });
  s.open({ ...updated, base: 1 });
  assert.deepEqual(s.submit(r, batch), receipt);
  assert.equal(s.state(r).questions[0]?.state, 'answered');
  assert.throws(() => s.submit(r, { ...batch, batchId: 'new' }), { status: 409 });

  // Applying the owner's answer by editing the referenced context block keeps unchanged
  // answered questions settled and unblocks revision-bound approvals.
  const applied = structuredClone(packet);
  applied.documents[0]!.blocks = [{ kind: 'prose', id: 'ctx', markdown: 'Applied: keep five versions.' }];
  const rev3 = s.open({ ...source(applied), base: 2 });
  assert.equal(s.state(r).questions[0]?.state, 'answered');
  assert.equal(s.state(r, 1).questions[0]?.state, 'answered');
  const g = pair();
  s.decide(
    r,
    {
      kind: 'accept',
      epoch: rev3.epoch,
      revision: rev3.revision,
      digest: rev3.digest,
      version: s.state(r).version,
      scope: 'policy',
      question: 'ok',
      operationId: 'approve-after-context-edit',
    },
    g,
  );

  // Changing the question's prompt/options/context ID still invalidates semanticHash and reopens it.
  const changedQuestion = structuredClone(applied);
  changedQuestion.questions[0]!.prompt = 'Keep history across backups too?';
  s.open({ ...source(changedQuestion), base: 3 });
  assert.equal(s.state(r).questions[0]?.state, 'open');
  assert.equal(s.state(r).approvals.length, 0);
  assert.equal(s.state(r, 3).questions[0]?.state, 'answered');
});

test('restart, takeover, expiry and mixed stale inputs cannot consume outstanding work', (t) => {
  const { store: s, review: r, batch, restart, advance } = fixture(t);
  s.submit(r, batch);
  const a = s.claim(r, 'a');
  assert.throws(() => s.claim(r, 'b'), { status: 409 });
  const b = s.claim(r, 'b', true);
  assert.throws(() => s.open({ ...source({ ...packet, title: 'Update' }), base: 1, lease: a }), {
    status: 409,
  });
  const ids = [{ id: 'A', version: 1 }];
  assert.throws(() => s.ack(r, a, 'one', ids), { status: 409 });
  assert.throws(() => s.ack(r, b, 'one', [...ids, { id: 'M', version: 2 }]), { status: 409 });
  const first = s.ack(r, b, 'one', ids);
  assert.deepEqual(s.ack(r, b, 'one', ids), first);
  assert.throws(() => s.ack(r, b, 'one', [{ id: 'M', version: 1 }]), { status: 409 });
  const db = restart();
  assert.throws(() => db.renew(r, b), { status: 409 });
  const c = db.claim(r, 'c');
  assert.equal(db.resume(r).items[0]?.status, 'acknowledged');
  advance(45_000);
  assert.throws(() => db.renew(r, c), { status: 409 });
  assert.equal(db.status(r).listener, 'absent');
  const d = db.claim(r, 'd');
  const body = {
    text: 'Done',
    items: [{ id: 'A', version: 2, outcome: 'applied', revision: 1, block: 'ctx' }],
  };
  assert.throws(() => db.reply(r, d, 'two', { ...body, items: [{ ...body.items[0]!, revision: 2 }] }));
  const result = db.reply(r, d, 'two', body);
  assert.deepEqual(db.reply(r, d, 'two', body), result);
  assert.equal(db.state(r).unreadCount, 1);
  assert.equal(db.resume(r).items[0]?.id, 'M');
});

test('exact blockers, read independence, reopened requests, immutable approval and replay', (t) => {
  const { store: s, review: r, batch, guard, pair } = fixture(t);
  const g = pair();
  const accept = {
    ...guard,
    kind: 'accept' as const,
    scope: 'policy',
    question: 'ok',
    operationId: 'approve',
    version: 1,
  };
  assert.throws(() => s.decide(r, accept, g), { status: 409, blockers: { questions: ['Q7'], items: [] } });
  s.submit(r, { ...batch, items: [answer, { kind: 'clarify', question: 'Q7', id: 'C', note: 'Why?' }] });
  const l = s.claim(r, 'owner');
  s.ack(r, l, 'ack', [{ id: 'C', version: 1 }]);
  s.reply(r, l, 'defer', {
    text: 'Later',
    items: [{ id: 'C', version: 2, outcome: 'deferred', reason: 'Checking' }],
  });
  const reopen = {
    ...guard,
    kind: 'reopenItem' as const,
    item: 'C',
    itemVersion: 3,
    version: 2,
    operationId: 'reopen',
  };
  assert.throws(() => s.decide(r, reopen, g), { status: 409 });
  assert.equal(s.resume(r).items.find((i) => i.id === 'C')?.reason, 'Checking');
  assert.throws(() => s.decide(r, { ...accept, version: 2 }, g), {
    status: 409,
    blockers: { questions: [], items: ['C'] },
  });
  s.reply(r, l, 'resolve', { text: 'Confirmed', items: [{ id: 'C', version: 3, outcome: 'answered' }] });
  assert.throws(() => s.decide(r, { ...reopen, version: 3 }, g), { status: 409 });
  s.decide(r, { ...reopen, version: 3, itemVersion: 4 }, g);
  assert.throws(() => s.decide(r, { ...accept, version: 4 }, g), {
    status: 409,
    blockers: { questions: [], items: ['C'] },
  });
  s.ack(r, l, 'again', [{ id: 'C', version: 5 }]);
  s.reply(r, l, 'resolve2', { text: 'Confirmed', items: [{ id: 'C', version: 6, outcome: 'answered' }] });
  const read = { ...guard, kind: 'read' as const, operationId: 'read', through: s.state(r).cursor };
  s.decide(r, read, g);
  s.decide(r, { ...read, operationId: 'older', through: 1 }, g);
  assert.equal(s.state(r).unreadCount, 0);
  s.submit(r, { ...batch, batchId: 'note', items: [message] });
  const command = { ...accept, version: 5 };
  const result = s.decide(r, command, g);
  assert.equal(result.version, 6);
  assert.throws(
    () =>
      s.decide(
        r,
        {
          ...guard,
          kind: 'reopenQuestion',
          question: 'Q7',
          questionVersion: 1,
          operationId: 'change',
          version: 6,
        },
        g,
      ),
    { status: 409 },
  );
  // The agent receives the approval as outstanding work with the exact accepted revision.
  const delivered = () => s.resume(r).items.filter((i) => i.body.kind === 'approval');
  const [item] = delivered();
  assert.deepEqual(item!.body, {
    id: item!.id,
    kind: 'approval',
    question: 'ok',
    scope: 'policy',
    revision: guard.revision,
    digest: guard.digest,
  });
  s.decide(r, { ...guard, kind: 'end', operationId: 'end', version: 6 }, g);
  assert.deepEqual(s.decide(r, command, g), result);
  assert.equal(s.state(r).approvals.length, 1);
  assert.equal(delivered().length, 1);
  s.ack(r, l, 'ack-approval', [{ id: item!.id, version: 1 }]);
  s.reply(r, l, 'did-approval', {
    text: 'Starting.',
    items: [{ id: item!.id, version: 2, outcome: 'answered' }],
  });
  assert.equal(delivered().length, 0);
});

test('feedback cannot carry an approval, and a refused approval delivers nothing', (t) => {
  const { store: s, review: r, batch, guard, pair } = fixture(t);
  const forged = {
    id: 'F',
    kind: 'approval',
    question: 'ok',
    scope: 'policy',
    revision: 1,
    digest: guard.digest,
  };
  assert.throws(() => s.submit(r, { ...batch, items: [forged] } as never));
  assert.throws(
    () =>
      s.decide(
        r,
        { ...guard, kind: 'accept', scope: 'policy', question: 'ok', operationId: 'early', version: 1 },
        pair(),
      ),
    { status: 409 },
  );
  assert.equal(s.resume(r).items.length, 0);
  assert.equal(s.state(r).approvals.length, 0);
});

test('delivery cursor splits one batch, excludes other reviews and skips completed pages', (t) => {
  const { store: s, review: r, batch } = fixture(t);
  const other = s.open({ ...source(), path: '/work/other.json', fresh: true }).review;
  s.submit(other, { ...batch, review: other });
  assert.throws(() => s.receipt(r, 'B'), { status: 404 });
  assert.throws(() => s.submit(r, { ...batch, review: other }), { status: 403 });
  assert.equal(s.resume(r).items.length, 0);
  const items: Item[] = Array.from({ length: 101 }, (_, i) => ({
    kind: 'comment',
    id: 'N' + i,
    question: 'Q7',
    note: 'Note ' + i,
  }));
  s.submit(r, { ...batch, items });
  const first = s.resume(r);
  assert.equal(first.items.length, 100);
  assert.equal(first.more, true);
  const second = s.resume(r, first.next);
  assert.equal(second.more, false);
  assert.equal(second.items[0]?.id, 'N100');
  assert.equal(s.state(r).openItems.length, 101);
  const l = s.claim(r, 'a');
  const targets = first.items.map(({ id, version }) => ({ id, version }));
  s.ack(r, l, 'seen', targets);
  s.reply(r, l, 'done', {
    text: 'Completed',
    items: targets.map(({ id }) => ({ id, version: 2, outcome: 'answered' })),
  });
  assert.deepEqual(s.resume(r).items, second.items);
  assert.equal(s.transcript(r, 0, 1, 2).more, true);
  assert.equal(s.transcript(r, 1, 1, 2).more, false);
  assert.throws(() => s.transcript(r, 100), { status: 410 });
  assert.equal(s.state(other).openItems.length, 2);
});

test('a deferred carried answer blocks until corrected, then becomes historical only', (t) => {
  const { store: s, review: r, batch, pair } = fixture(t);
  const g = pair();
  s.submit(r, batch);
  const { revision, digest, epoch } = s.open({ ...source({ ...packet, title: 'Revised' }), base: 1 });
  const lease = s.claim(r, 'agent');
  s.ack(r, lease, 'seen', [{ id: 'A', version: 1 }]);
  s.reply(r, lease, 'later', {
    text: 'Check',
    items: [{ id: 'A', version: 2, outcome: 'clarify', reason: 'Which years?' }],
  });
  const cmd = {
    revision,
    digest,
    epoch,
    version: 4,
    kind: 'accept' as const,
    scope: 'policy',
    question: 'ok',
    operationId: 'accept',
  };
  assert.throws(() => s.decide(r, cmd, g), { status: 409, blockers: { questions: [], items: ['A'] } });
  const correction: Item = {
    id: 'A2',
    kind: 'answer',
    question: 'Q7',
    version: 1,
    answer: { kind: 'choice', values: ['drop'] },
  };
  const fresh = { ...batch, batchId: 'fix', revision, digest, items: [correction] };
  assert.throws(() => s.submit(r, fresh), { status: 409 });
  s.submit(r, { ...fresh, items: [{ ...correction, follows: 'A' }] });
  s.decide(r, { ...cmd, version: 5 }, g);
  assert.equal(s.state(r).approvals.length, 1);
  assert.equal(s.state(r, 1).approvals.length, 0);
  // The deferred answer, its correction, the message and the approval itself.
  assert.equal(s.state(r).openItems.length, 4);
});

test('replay bypasses attachment staging only for an identical committed batch', (t) => {
  const { store: s, review: r, batch } = fixture(t);
  const files = ['a'.repeat(64)];
  const upload = { ...batch, items: [{ id: 'M', kind: 'message' as const, files }] };
  assert.throws(() => s.submit(r, upload), { status: 422 });
  const receipt = s.submit(r, upload, (id, epoch, digests, batchId) => {
    assert.deepEqual([id, epoch, digests, batchId], [r, 1, files, 'B']);
    return true;
  });
  assert.deepEqual(s.submit(r, upload), receipt);
  assert.throws(() => s.submit(r, batch), { status: 409 });
});

test('snapshot reconstructs the answer, open work and read position without transcript replay', (t) => {
  const { store: s, review: r, batch, guard, pair, restart } = fixture(t);
  const note: Item = {
    id: 'N',
    kind: 'annotation',
    anchor: { kind: 'block', block: 'ctx' },
    note: 'Please explain.',
  };
  s.submit(r, { ...batch, items: [answer, note, message] });
  const l = s.claim(r, 'agent');
  s.ack(r, l, 'seen', [
    { id: 'A', version: 1 },
    { id: 'N', version: 1 },
  ]);
  s.decide(r, { ...guard, kind: 'read', through: 2, operationId: 'read' }, pair());
  s.reply(r, l, 'done', { text: 'Recorded', items: [{ id: 'A', version: 2, outcome: 'answered' }] });
  const db = restart();
  const state = db.state(r);
  assert.deepEqual([state.cursor, state.readSeq, state.unreadCount, state.version], [5, 2, 1, 2]);
  assert.deepEqual(state.questions[0], {
    id: 'Q7',
    state: 'answered',
    version: 1,
    answer: {
      itemId: 'A',
      batchId: 'B',
      revision: 1,
      value: { kind: 'choice', values: ['keep'] },
      note: 'Keep five',
      status: 'answered',
      itemVersion: 3,
    },
  });
  assert.deepEqual(
    state.openItems.map((i) => [i.id, i.status]),
    [
      ['N', 'acknowledged'],
      ['M', 'received'],
    ],
  );
  assert.throws(() => db.decide(r, { ...guard, kind: 'read', through: 6, operationId: 'future' }, pair()), {
    status: 409,
  });
  assert.equal(db.state(r).readSeq, 2);
});

test('agent closure, renewed lease and versioned question reopening preserve history', (t) => {
  const { store: s, review: r, batch, guard, pair, advance } = fixture(t);
  s.submit(r, batch);
  const cmd = {
    ...guard,
    kind: 'reopenQuestion' as const,
    question: 'Q7',
    questionVersion: 1,
    version: 2,
    operationId: 'reopen',
  };
  const g = pair();
  assert.throws(() => s.decide(r, { ...cmd, questionVersion: 0 }, g), { status: 409 });
  s.decide(r, cmd, g);
  assert.deepEqual(s.state(r).questions[0], { id: 'Q7', version: 2, state: 'reopened' });
  const lease = s.claim(r, 'agent');
  advance(44_999);
  s.renew(r, lease);
  advance(1);
  assert.throws(() => s.end(r, 1, 1), { status: 409 });
  s.release(r, lease);
  assert.throws(() => s.end(r, 1, 1, lease), { status: 409 });
  assert.equal(s.end(r, 1, 1).closed, 'agent');
  assert.equal(s.open(source()).epoch, 2);
  assert.throws(() => s.end(r, 1, 1), { status: 409 });
  assert.equal(s.resume(r).items.length, 2);
  assert.deepEqual(s.receipt(r, 'B').items, ['A', 'M']);
});

test('poll finds new feedback behind a full page of deferred work', async (t) => {
  const { waitForWork } = await import('../packages/cli/src/poll.ts');
  const { store: s, review, batch } = fixture(t);
  const items: Item[] = Array.from({ length: 100 }, (_, i) => ({
    id: 'N' + i,
    kind: 'comment',
    question: 'Q7',
    note: 'Check',
  }));
  s.submit(review, { ...batch, items: [...items, message] });
  const lease = s.claim(review, 'listener');
  s.ack(
    review,
    lease,
    'seen',
    items.map(({ id }) => ({ id, version: 1 })),
  );
  s.reply(review, lease, 'later', {
    text: 'Later',
    items: items.map(({ id }) => ({ id, version: 2, outcome: 'deferred', reason: 'Later' })),
  });
  const result = await waitForWork({
    review,
    lease,
    timeoutMs: 0,
    call: async (command, args) => {
      if (command === 'resume') return s.resume(review, args.after as number | undefined, args.poll === true);
      if (command === 'renew') return s.renew(review, lease);
      return s.release(review, lease);
    },
  });
  assert.equal(result.status, 'items');
  assert.deepEqual(
    result.work?.items.map((i) => (i as { id: string }).id),
    ['M'],
  );
  assert.equal(s.resume(review).items.length, 100);
});

test('poll cannot return terminal feedback under a displaced lease', async (t) => {
  const { waitForWork } = await import('../packages/cli/src/poll.ts');
  const { store: s, review, batch } = fixture(t);
  const lease = s.claim(review, 'old');
  s.submit(review, { ...batch, end: true });
  s.claim(review, 'next', true);
  const result = await waitForWork({
    review,
    lease,
    timeoutMs: 0,
    call: async (command) => {
      if (command === 'resume') return s.resume(review);
      return s.renew(review, lease);
    },
  });
  assert.equal(result.status, 'replaced');
  assert.equal(result.work, undefined);
});

test('a reopened item waits for Send, arrives once with its original and holds what the original held', (t) => {
  const { store: s, review: r, batch, guard, pair } = fixture(t);
  const g = pair();
  s.submit(r, {
    ...batch,
    items: [answer, { kind: 'clarify', question: 'Q7', id: 'C', note: 'Why?' }, message],
  });
  const l = s.claim(r, 'owner');
  const reopen = (id: string, follows: string, note?: string): Item => ({
    id,
    kind: 'reopen',
    follows,
    ...(note ? { note } : {}),
  });
  const send = (batchId: string, items: Item[]) => s.submit(r, { ...batch, batchId, items });
  // Unfinished work cannot be reopened, and one bad item saves nothing.
  const before = s.state(r);
  assert.throws(() => send('early', [{ ...message, id: 'M2' }, reopen('R0', 'C')]), { status: 409 });
  assert.throws(() => send('unknown', [reopen('R0', 'nope')]), { status: 422 });
  assert.deepEqual(s.state(r), before);

  s.ack(r, l, 'ack', [
    { id: 'C', version: 1 },
    { id: 'M', version: 1 },
  ]);
  s.reply(r, l, 'done', {
    text: 'Done',
    items: [
      { id: 'C', version: 2, outcome: 'answered' },
      { id: 'M', version: 2, outcome: 'answered' },
    ],
  });
  assert.throws(() => send('twice', [reopen('R0', 'M'), reopen('R1', 'M')]), { status: 422 });

  // A reopen can be the whole send. A repeated send returns the same receipt.
  const receipt = send('again', [reopen('R1', 'C', 'Still unclear')]);
  assert.deepEqual(send('again', [reopen('R1', 'C', 'Still unclear')]), receipt);
  const work = s.resume(r).items.filter((i) => i.id === 'R1');
  assert.equal(work.length, 1);
  assert.equal(work[0]!.status, 'received');
  assert.deepEqual(work[0]!.original, { kind: 'clarify', question: 'Q7', id: 'C', note: 'Why?' });
  assert.deepEqual(work[0]!.context, { revision: 1, question: 'Q7' });
  assert.deepEqual(
    s
      .state(r)
      .openItems.filter((i) => i.kind === 'reopen')
      .map((i) => 'question' in i && i.question),
    ['Q7'],
  );
  assert.throws(() => send('other-tab', [reopen('R2', 'C')]), { status: 409 });

  const accept = {
    ...guard,
    kind: 'accept' as const,
    scope: 'policy',
    question: 'ok',
    operationId: 'approve',
    version: s.state(r).version,
  };
  assert.throws(() => s.decide(r, accept, g), { status: 409, blockers: { questions: [], items: ['R1'] } });
  s.ack(r, l, 'ack2', [{ id: 'R1', version: 1 }]);
  s.reply(r, l, 'done2', { text: 'Clear now', items: [{ id: 'R1', version: 2, outcome: 'answered' }] });

  // The next round reopens the latest item and still carries the first text.
  send('third', [reopen('R3', 'R1')]);
  assert.equal(s.resume(r).items.find((i) => i.id === 'R3')!.original!.id, 'C');
  s.ack(r, l, 'ack3', [{ id: 'R3', version: 1 }]);
  s.reply(r, l, 'done3', { text: 'Clear', items: [{ id: 'R3', version: 2, outcome: 'answered' }] });
  s.decide(r, { ...accept, version: s.state(r).version }, g);
  const approval = s.resume(r).items.find((i) => i.body.kind === 'approval')!;
  s.ack(r, l, 'ack4', [{ id: approval.id, version: 1 }]);
  s.reply(r, l, 'done4', { text: 'Started', items: [{ id: approval.id, version: 2, outcome: 'answered' }] });
  assert.throws(() => send('approval', [reopen('R4', approval.id)]), { status: 422 });
});

test('a reopened answer keeps its answer in the next revision', (t) => {
  const { store: s, review: r, batch, guard } = fixture(t);
  s.submit(r, { ...batch, items: [answer] });
  const l = s.claim(r, 'owner');
  s.ack(r, l, 'ack', [{ id: 'A', version: 1 }]);
  s.reply(r, l, 'done', { text: 'Done', items: [{ id: 'A', version: 2, outcome: 'answered' }] });
  s.submit(r, { ...batch, batchId: 'again', items: [{ id: 'R', kind: 'reopen', follows: 'A' }] });
  s.open({ ...source({ ...packet, title: 'Next' }), base: guard.revision, lease: l });
  assert.equal(s.state(r).questions[0]!.state, 'answered');
  assert.equal(s.resume(r).items[0]!.id, 'R');
});
