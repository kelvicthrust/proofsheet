import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blockers, isWaiting, waitingText, withAgent, type View } from '../packages/shell/src/approvals.ts';
import { edit, newDraft, queue } from '../packages/shell/src/drafts.ts';
import { approvalNotice } from '../packages/shell/src/pickup.ts';

const approval = {
  id: 'AP',
  kind: 'approval',
  scope: 's',
  covers: ['doc'],
  requires: ['Q1'],
  required: true,
};
const base = (patch: object = {}): View =>
  ({
    state: {
      revision: 2,
      head: 2,
      closed: 'open',
      cursor: 5,
      approvals: [],
      openItems: [],
      packet: {
        documents: [{ id: 'doc', blocks: [{ id: 'b' }] }],
        questions: [
          { id: 'Q1', kind: 'text', context: 'elsewhere' },
          { id: 'Q2', kind: 'text', context: 'b', required: true },
          { id: 'Q3', kind: 'text', context: 'b', required: false },
          approval,
        ],
      },
      questions: [
        { id: 'Q1', state: 'answered', answer: { status: 'received' } },
        { id: 'Q2', state: 'answered', answer: { status: 'acknowledged' } },
        { id: 'Q3', state: 'open' },
      ],
      ...patch,
    },
    drafts: {},
    conflicts: {},
    sent: [],
  }) as unknown as View;
const q = approval as never;
const draft = (id: string, patch: object) => ({
  [`q:${id}`]: { data: edit(newDraft(`q:${id}`, 2, { questionId: id, where: id }), patch) },
});

test('an approval waits for the agent to finish with feedback on this revision', () => {
  const item = (patch: object) => base({ openItems: [{ kind: 'message', revision: 2, ...patch }] });
  for (const status of ['received', 'acknowledged']) {
    assert.equal(isWaiting(q, item({ status })), true);
    assert.equal(
      waitingText(item({ status })),
      'Approval opens once the agent has worked through what you sent.',
    );
  }
  // The agent has answered, a newer revision replaced it, or it is another scope's approval.
  for (const patch of [
    { status: 'deferred' },
    { status: 'received', revision: 1 },
    { status: 'received', kind: 'approval' },
  ])
    assert.equal(isWaiting(q, item(patch)), false);
  // From Send until the page has caught up with the host.
  assert.equal(isWaiting(q, { ...base(), pending: { revision: 2 } }), true);
  assert.equal(isWaiting(q, { ...base(), sent: [{ receipt: { revision: 2, sequence: 6 } }] }), true);
  assert.equal(isWaiting(q, { ...base(), sent: [{ receipt: { revision: 2, sequence: 5 } }] }), false);
  // The owner's own draft keeps the card, but it still cannot be approved.
  const own = { ...item({ status: 'received' }), drafts: draft('AP', { note: 'wait' }) } as View;
  assert.equal(isWaiting(q, own), false);
  assert.equal(withAgent(own), true);
});

test('an approval appears once its answers are settled', () => {
  assert.equal(isWaiting(q, base()), false);
  assert.equal(waitingText(base()), '');
  assert.equal(isWaiting({ id: 'Q3', kind: 'text' } as never, base()), false);
});

test('missing, unsent and held prerequisites keep an approval out of the list', () => {
  const open = base({ questions: [{ id: 'Q1', state: 'open' }] });
  assert.equal(isWaiting(q, open), true);
  assert.equal(waitingText(open), 'Approval opens after you answer and send Q1 and Q2.');
  const edited = { ...base(), drafts: draft('Q1', { text: 'changed' }) } as View;
  assert.equal(isWaiting(q, edited), true);
  assert.equal(waitingText(edited), 'Approval opens after you answer and send Q1.');
  // A note is a comment, and an optional question is not a prerequisite.
  assert.equal(isWaiting(q, { ...base(), drafts: draft('Q1', { note: 'FYI' }) } as View), false);
  assert.equal(isWaiting(q, { ...base(), drafts: draft('Q3', { text: 'x' }) } as View), false);
  for (const kind of ['clarify', 'defer', 'reopen']) {
    const held = base({ openItems: [{ question: 'Q2', kind, revision: 2, status: 'received' }] });
    assert.equal(isWaiting(q, held), true);
    assert.equal(waitingText(held), 'Approval opens once your request on Q2 is resolved.');
    assert.equal(isWaiting(q, base({ openItems: [{ question: 'Q2', kind, revision: 1 }] })), false);
  }
  assert.equal(
    isWaiting(
      q,
      base({
        questions: ['Q1', 'Q2'].map((id) => ({ id, state: 'answered', answer: { status: 'deferred' } })),
      }),
    ),
    true,
  );
});

test('optional covered decisions block confirmation without hiding the approval', () => {
  const view = base();
  assert.equal(blockers(q, view).scopeDirty, false);
  view.drafts = draft('Q3', { text: 'pending' });
  assert.equal(blockers(q, view).scopeDirty, true);
  assert.equal(isWaiting(q, view), false);
  view.drafts = {};
  view.conflicts['q:Q3'] = {};
  assert.equal(blockers(q, view).scopeDirty, true);
  assert.equal(isWaiting(q, view), false);
  view.conflicts['q:Q2'] = {};
  assert.equal(isWaiting(q, view), true);
  view.conflicts['q:AP'] = {};
  assert.equal(isWaiting(q, view), false);
});

test('an unsent comment on the approval itself keeps it visible but blocks confirmation', () => {
  const view = base();
  view.drafts = draft('AP', { note: 'Hold off' });
  assert.equal(isWaiting(q, view), false);
  assert.equal(blockers(q, view).scopeDirty, true);
});

test('a queued approval comment remains accessible for Revert after clearing the editor', () => {
  const view = base({ questions: [] });
  const comment = draft('AP', { note: 'Check the caption' })['q:AP']!.data;
  const queued = queue(comment, q, 1, 'comment').draft!;
  view.drafts['q:AP'] = { data: edit(queued, { note: '' }) };
  assert.equal(isWaiting(q, view), false);
});

test('given, historical, closed and drafted approvals stay visible', () => {
  const questions = [{ id: 'Q1', state: 'open' }];
  assert.equal(isWaiting(q, base({ questions, approvals: [{ scope: 's', revision: 2 }] })), false);
  assert.equal(isWaiting(q, base({ questions, head: 3 })), false);
  assert.equal(isWaiting(q, base({ questions, closed: 'ended' })), false);
  assert.equal(
    isWaiting(q, { ...base({ questions }), drafts: draft('AP', { note: 'wait' }) } as View),
    false,
  );
});

test('the chat is told of an approval once its listener and the rate limit allow', () => {
  const want = { question: 'AP', revision: 2, epoch: 1, binding: 'b1' };
  const state = (recontact: object = {}, item: object = {}, patch: object = {}) =>
    ({
      epoch: 1,
      closed: 'open',
      presence: { listener: 'absent' },
      openItems: [
        { kind: 'approval', question: 'AP', revision: 2, status: 'received', batchId: 'B', ...item },
      ],
      recontact: {
        mode: 'orca',
        delivery: 'queue',
        state: 'idle',
        binding: 'b1',
        targetLabel: 'Chat',
        eligibleBatchId: 'B',
        ...recontact,
      },
      ...patch,
    }) as unknown as Parameters<typeof approvalNotice>[0];
  const ready = approvalNotice(state(), want);
  assert.equal(typeof ready === 'object' && ready.batchId, 'B');
  const live = { presence: { listener: 'busy' } };
  assert.equal(approvalNotice(state({ eligibleBatchId: undefined }, {}, live), want), 'wait');
  const superseded = state({ eligibleBatchId: undefined }, {}, live);
  superseded.openItems.push({
    id: 'later',
    batchId: 'later',
    kind: 'message',
    revision: 2,
    status: 'received',
    version: 1,
  });
  assert.equal(approvalNotice(superseded, want), 'done');
  assert.equal(
    approvalNotice(state({ eligibleBatchId: undefined, retryAfter: '2026-01-01T00:00:00Z' }), want),
    'wait',
  );
  // Picked up, already requested, superseded by a later Send, or no longer the confirmed destination.
  for (const settled of [
    state({}, { status: 'acknowledged' }),
    state({}, { revision: 1 }),
    state({ state: 'requested', eligibleBatchId: undefined }),
    state({ eligibleBatchId: 'later' }),
    state({ eligibleBatchId: undefined }),
    state({ binding: 'b2' }),
    state({}, {}, { closed: 'owner' }),
    state({}, {}, { epoch: 2 }),
  ])
    assert.equal(approvalNotice(settled, want), 'done');
});
