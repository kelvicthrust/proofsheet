import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Entry, State } from '../packages/contracts/src/index.ts';
import { edit, queue, settle } from '../packages/shell/src/drafts.ts';
import {
  againDraft,
  readyWords,
  resultWords,
  sendWords,
  sentWords,
  thread,
  timeWords,
  type Sent,
} from '../packages/shell/src/thread.ts';

let sequence = 0;
const at = (n: number) => new Date(Date.UTC(2026, 11, 30, 12, n)).toISOString();
const entry = (kind: string, body: unknown) =>
  ({ sequence: ++sequence, at: at(sequence), epoch: 1, revision: 1, subject: 's', kind, body }) as Entry;
const sent = (...items: { id: string; kind: string; [k: string]: unknown }[]) =>
  entry('batch', { receipt: { batchId: `b-${items[0]!.id}` }, items });
const ack = (...ids: string[]) => entry('ack', { items: ids.map((id) => ({ id, version: 2 })) });
const reply = (text: string, outcomes: Record<string, string> = {}, reason?: string) =>
  entry('reply', {
    text,
    items: Object.entries(outcomes).map(([id, outcome]) => ({ id, version: 3, outcome, reason })),
  });
const note = (id: string) => ({
  id,
  kind: 'annotation',
  note: `note ${id}`,
  anchor: { block: 'b', kind: 'block' },
});
const state = (patch: Record<string, unknown> = {}) =>
  ({ openItems: [], readSeq: 0, ...patch }) as unknown as Pick<State, 'openItems' | 'readSeq'>;

test('older finished exchanges fold away while anything new or unfinished stays in view', () => {
  sequence = 0;
  const entries = [
    sent({ id: 'a', kind: 'message', note: 'hi' }),
    reply('one', { a: 'answered' }),
    sent(note('b'), note('c')),
    ack('b', 'c'),
    reply('two', { b: 'applied', c: 'applied' }, 'Folded now.'),
    reply('three'),
    sent(note('d')),
    reply('four'),
  ];
  const open = { id: 'd', status: 'received', kind: 'annotation' };
  const view = thread(entries, state({ readSeq: 6, openItems: [open] }));
  assert.deepEqual(
    view.earlier.map((t) => t.kind),
    ['sent', 'reply'],
  );
  assert.deepEqual(
    view.turns.map((t) => t.kind),
    ['sent', 'reply', 'reply', 'sent', 'reply'],
  );
  const replies = view.turns.flatMap((t) => (t.kind === 'reply' ? [t] : []));
  const [second, third] = view.turns.filter((t) => t.kind === 'sent') as [Sent, Sent];
  // Each reply carries what it said about each item.
  assert.deepEqual(
    replies.map((r) => [r.text, r.outcomes.map((o) => [o.line.item.id, o.result.reason, o.current])]),
    [
      [
        'two',
        [
          ['b', 'Folded now.', true],
          ['c', 'Folded now.', true],
        ],
      ],
      ['three', []],
      ['four', []],
    ],
  );
  assert.equal(second.pickedUp, at(4));
  assert.equal(resultWords(replies[0]!.outcomes), 'Both done');
  assert.equal(third.active, true);
  assert.deepEqual(view.unread, [8]);
  // An older exchange that still needs someone is never folded into Earlier.
  const early = thread(entries, state({ readSeq: 8, openItems: [{ ...open, id: 'a' }] }));
  assert.equal(early.earlier.length, 0);
});

test('only the newest word on an item can be answered, and a follow-up names what it adds to', () => {
  sequence = 0;
  const entries = [
    sent(note('a')),
    reply('which?', { a: 'clarify' }, 'Which one?'),
    sent({ ...note('b'), follows: 'a' }),
    reply('done', { a: 'applied', b: 'answered' }),
  ];
  const { earlier, turns } = thread(entries, state({ readSeq: 4 }));
  const all = [...earlier, ...turns];
  const outcomes = all.flatMap((t) => (t.kind === 'reply' ? t.outcomes : []));
  assert.deepEqual(
    outcomes.map((o) => [o.line.item.id, o.result.outcome, o.current]),
    [
      ['a', 'clarify', false],
      ['a', 'applied', true],
      ['b', 'answered', true],
    ],
  );
  assert.equal(outcomes[0]!.line.followed, true);
  assert.equal(outcomes[2]!.line.follows!.about.id, 'a');
});

test('a previous follow-up does not answer a later clarification on the same item', () => {
  sequence = 0;
  const entries = [
    sent(note('a')),
    reply('which?', { a: 'clarify' }, 'Which one?'),
    sent({ ...note('b'), follows: 'a' }),
  ];
  const original = () => (thread(entries, state()).turns[0] as Sent).lines[0]!;
  assert.equal(original().followed, true);
  entries.push(reply('when?', { a: 'clarify' }, 'When should it change?'));
  assert.equal(original().followed, false);
});

test('a reopened item points at the first text and clears the old link', () => {
  sequence = 0;
  const entries = [
    sent(note('a')),
    reply('done', { a: 'applied' }),
    sent({ id: 'r1', kind: 'reopen', follows: 'a' }),
    reply('done', { r1: 'applied' }),
    sent({ id: 'r2', kind: 'reopen', follows: 'r1', note: 'Still wrong' }),
  ];
  const view = thread(entries, state({ readSeq: 5, openItems: [{ id: 'r2', status: 'acknowledged' }] }));
  const lines = [...view.earlier, ...view.turns].flatMap((t) => (t.kind === 'sent' ? t.lines : []));
  assert.deepEqual(
    lines.map((l) => [l.item.id, l.about.id, l.reopened]),
    [
      ['a', 'a', true],
      ['r1', 'a', true],
      ['r2', 'a', false],
    ],
  );
  assert.equal(sentWords(lines.slice(2)), 'You sent 1 reopened note');
});

test('plain words count what is ready, sent and finished', () => {
  const [answer, reopen, remark] = [{ kind: 'answer' }, { kind: 'reopen' }, { kind: 'annotation' }];
  assert.equal(readyWords([], false), '');
  assert.equal(readyWords([], true), 'Your message is ready');
  assert.equal(readyWords([answer!, remark!, remark!], false), '1 answer and 2 notes ready');
  assert.equal(readyWords([reopen!], true), '1 reopened note and a message ready');
  assert.equal(sendWords(0, false), 'Send');
  assert.equal(sendWords(0, true), 'Send message');
  assert.equal(sendWords(1, false), 'Send 1 item');
  assert.equal(sendWords(3, true), 'Send 3 items and message');
  const line = (kind: string, outcome?: string) =>
    ({ item: { kind, revision: 5 }, about: {}, reopened: false, result: outcome && { outcome } }) as never;
  assert.equal(sentWords([line('message')]), 'You sent a message');
  assert.equal(
    sentWords([line('answer'), line('annotation'), line('message')]),
    'You sent 2 items and a message',
  );
  assert.equal(sentWords([line('approval')]), 'You approved revision 5');
  assert.equal(resultWords([line('message', 'answered')]), 'Answered');
  assert.equal(
    resultWords([line('a', 'clarify'), line('a', 'deferred')]),
    '1 needs more from you and 1 deferred',
  );
  assert.equal(resultWords([line('a', 'applied'), line('a')]), 'Waiting for the agent');
  const now = new Date(2026, 11, 31, 16, 0);
  assert.match(timeWords(new Date(2026, 11, 31, 15, 5).toISOString(), now), /^3:05.PM$|^15:05$/);
  assert.match(timeWords(new Date(2026, 11, 30, 15, 5).toISOString(), now), /30/);
});

test('a follow-up needs words and keeps only places that still exist; a reopen needs neither', () => {
  const packet = { documents: [{ blocks: [{ id: 'b' }] }], questions: [] };
  const now = { revision: 2, packet } as unknown as State;
  const cell = { block: 'b', kind: 'cell', row: 'r', column: 1, quote: 'q' };
  const line = {
    item: { id: 'a' },
    about: { ...note('a'), anchor: cell, question: 'gone' },
    reopened: false,
  } as never;
  const follow = againDraft('follow', line, 1, now, 'note a', 'More');
  assert.deepEqual(follow.anchor, { block: 'b', kind: 'block' });
  assert.equal(follow.questionId, undefined);
  assert.deepEqual(againDraft('follow', line, 2, now, 'note a', 'More').anchor, cell);
  assert.ok(queue(againDraft('follow', line, 2, now, 'note a', ''), undefined, 0, 'i').error);
  assert.deepEqual(
    queue(againDraft('reopen', line, 1, now, 'note a', ''), undefined, 0, 'i').draft!.queued!.item,
    {
      id: 'i',
      kind: 'reopen',
      follows: 'a',
    },
  );

  // Typing after a reopen was sent becomes a note on it, never a second reopen.
  const queued = queue(againDraft('reopen', line, 1, now, 'note a', ''), undefined, 0, 'i').draft!;
  const reserved = { key: queued.key, version: queued.version, itemId: 'i' };
  assert.equal(settle(queued, reserved), null);
  const typed = settle(edit(queued, { note: 'One more thing' }), reserved)!;
  assert.equal(queue(typed, undefined, 0, 'j').draft!.queued!.item.kind, 'message');
  assert.equal(typed.follows, 'i');
});

test('following a reopen on a newer revision never resends a removed table cell', () => {
  const anchor = { kind: 'cell', block: 'table', row: 'removed', column: 1, quote: 'old' };
  const entries = [
    sent({ ...note('a'), anchor }),
    reply('Done', { a: 'answered' }),
    { ...sent({ id: 'r', kind: 'reopen', follows: 'a' }), revision: 2 },
    reply('Done again', { r: 'answered' }),
  ];
  const packet = { documents: [{ blocks: [{ id: 'table', rows: [] }] }], questions: [] };
  const now = { revision: 2, packet } as unknown as State;
  const turn = thread(entries, state({ readSeq: sequence })).turns[0] as Sent;
  const draft = againDraft('follow', turn.lines[0]!, turn.revision, now, 'note a', 'More');
  assert.deepEqual(queue(draft, undefined, 0, 'next').draft!.queued!.item, {
    id: 'next',
    kind: 'annotation',
    follows: 'r',
    note: 'More',
    anchor: { kind: 'block', block: 'table' },
  });
});
