import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Question, Receipt } from '../packages/contracts/src/index.ts';
import { deliver, type Transport } from '../packages/shell/src/delivery.ts';
import { edit, freeze, newDraft, queue, revert, settle, statusOf } from '../packages/shell/src/drafts.ts';
import { parsePick, standaloneTabDocument } from '../packages/shell/src/preview.ts';

const question = {
  id: 'q7',
  prompt: 'How many retries?',
  why: 'w',
  context: 'b1',
  required: true,
  kind: 'single',
  custom: false,
  recommend: 'five',
  options: [
    { value: 'three', label: 'Three', consequence: 'c' },
    { value: 'five', label: 'Five', consequence: 'c' },
  ],
} as Question;
const target = { review: 'r1', epoch: 1, revision: 1, digest: 'a'.repeat(64) };
const draft = () => newDraft('q:q7', 1, { questionId: 'q7' });
const queued = (value: string, id: string) =>
  queue(edit(draft(), { values: [value] }), question, 0, id).draft!;
const receipt = { batchId: 'b1' } as Receipt;
const fail = (status: number) => Object.assign(new Error(`status ${status}`), { status });

test('a recommendation is never an answer', () => {
  assert.match(queue(draft(), question, 0, 'i1').error!, /Choose/);
});

test('a note without a choice queues as a comment', () => {
  const result = queue(edit(draft(), { note: 'why five?' }), question, 0, 'i1');
  assert.equal(result.draft!.queued!.item.kind, 'comment');
});

test('clarify and defer need a reason', () => {
  assert.match(queue(edit(draft(), { mode: 'defer' }), question, 0, 'i1').error!, /reason/);
});

test('an edit after queueing is held back until updated, and revert restores the queued value', () => {
  const changed = edit(queued('three', 'i1'), { values: ['five'] });
  assert.equal(statusOf(changed, 0), 'edited');
  assert.equal(
    freeze({ target, drafts: [changed], message: '', versions: { q7: 0 }, batchId: 'b1', messageId: 'm1' }),
    null,
  );
  assert.deepEqual(revert(changed).values, ['three']);
  assert.equal(statusOf(revert(changed), 0), 'queued');
});

test('a changed question version makes a queued answer stale', () => {
  assert.equal(statusOf(queued('five', 'i1'), 1), 'stale');
});

test('freeze sends selected items and a trimmed, separate message', () => {
  const skipped = { ...queued('three', 'i2'), key: 'q:other', pick: false };
  const frozen = freeze({
    target,
    drafts: [queued('five', 'i1'), skipped],
    message: '  keep  spaces  ',
    versions: { q7: 0 },
    batchId: 'b1',
    messageId: 'm1',
  })!;
  assert.deepEqual(
    frozen.batch.items.map((i) => i.id),
    ['i1', 'm1'],
  );
  assert.equal((frozen.batch.items[1] as { note: string }).note, 'keep  spaces');
  assert.equal(frozen.reserved.length, 1);
});

test('a receipt removes only the reserved version; a successor follows it', () => {
  const sent = queued('three', 'i1');
  const reserved = { key: sent.key, version: sent.version, itemId: 'i1' };
  assert.equal(settle(sent, reserved), null);
  const successor = settle(edit(sent, { values: ['five'] }), reserved)!;
  assert.equal(successor.follows, 'i1');
  assert.equal(successor.queued, undefined);
});

test('a lost response is recovered by lookup without a second submit', async () => {
  let submits = 0;
  let stored = false;
  const transport: Transport = {
    lookup: async () => (stored ? receipt : null),
    submit: async () => {
      submits++;
      stored = true;
      throw new TypeError('connection lost');
    },
  };
  const first = await deliver({ batchId: 'b1', body: '{}', attempts: 0 }, transport, true);
  assert.equal(first.kind, 'unsure');
  const second = await deliver({ batchId: 'b1', body: '{}', attempts: 1 }, transport, true);
  assert.equal(second.kind, 'stored');
  assert.equal(submits, 1);
});

test('a lookup miss replays the same bytes, but never across an epoch', async () => {
  const bodies: string[] = [];
  const transport: Transport = {
    lookup: async () => null,
    submit: async (body) => (bodies.push(body), receipt),
  };
  const batch = { batchId: 'b1', body: '{"batchId":"b1"}', attempts: 2 };
  assert.equal((await deliver(batch, transport, false)).kind, 'reconcile');
  assert.equal(bodies.length, 0);
  assert.equal((await deliver(batch, transport, true)).kind, 'stored');
  assert.deepEqual(bodies, [batch.body]);
});

test('only a definite rejection releases a batch', async () => {
  const attempt = (status: number) =>
    deliver(
      { batchId: 'b1', body: '{}', attempts: 0 },
      {
        lookup: async () => null,
        submit: async () => {
          throw fail(status);
        },
      },
      true,
    );
  assert.equal((await attempt(422)).kind, 'rejected');
  assert.equal((await attempt(503)).kind, 'unsure');
  assert.equal((await attempt(429)).kind, 'unsure');
  assert.equal((await attempt(401)).kind, 'pair');
});

test('preview messages must match the mount and stay inside the frame', () => {
  const pick = {
    type: 'pick',
    generation: 3,
    locator: 'button:nth-of-type(1)',
    viewport: [800, 600],
    bounds: [0.1, 0.1, 0.2, 0.2],
  };
  assert.ok(parsePick(pick, 3));
  assert.equal(parsePick(pick, 4), null);
  assert.equal(parsePick({ ...pick, bounds: [0.9, 0.1, 0.2, 0.2] }, 3), null);
  assert.equal(parsePick({ ...pick, bearer: 'x' }, 3), null);
  assert.equal(parsePick({ ...pick, quote: 'x'.repeat(20_000) }, 3), null);
});

test('approval distinguishes unsent decisions from informational comments', async () => {
  const { hasDecisionEdit } = await import('../packages/shell/src/drafts.ts');
  assert.equal(hasDecisionEdit(edit(draft(), { note: 'FYI' })), false);
  for (const patch of [
    { custom: true, text: 'six' },
    { text: 'changed' },
    { rows: { r: { value: 'keep', note: '' } } },
    { mode: 'defer' as const },
    { mode: 'clarify' as const },
  ])
    assert.equal(hasDecisionEdit(edit(draft(), patch)), true);
  assert.equal(hasDecisionEdit(edit(queued('three', 'a'), { values: [] })), true);
});

test('standaloneTabDocument isolates untrusted HTML inside a script-free sandboxed iframe', () => {
  const doc = standaloneTabDocument('Demo "A" <script>', '<script>alert("x")</script><p>hi</p>');
  assert.match(
    doc,
    /Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' data:;[^"]*connect-src 'none'; frame-src 'self' about: data:/,
  );
  assert.match(doc, /<iframe sandbox="allow-scripts" referrerpolicy="no-referrer"/);
  assert.ok(!doc.includes('allow-same-origin'));
  assert.ok(!doc.includes('<script'));
  assert.ok(doc.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'));
  assert.ok(doc.includes('Demo &quot;A&quot; &lt;script&gt; · Proofsheet'));
});
