import {
  canonical,
  type Answer,
  type ApprovalItem,
  type Decision,
  type Item,
  type Packet,
  type Question,
} from '../../../contracts/src/index.ts';
import { type Database, type Head, fail, hash } from './database.ts';

type Approval = Extract<Question, { kind: 'approval' }>;
type RecordRow = {
  id: string;
  semanticHash: string;
  version: number;
  state: string;
  answerItem: string | null;
  status: string | null;
};

function records(db: Database, review: string, revision: number) {
  const rows = db.all<RecordRow>(
    `SELECT q.*,i.status FROM questions q LEFT JOIN items i
    ON i.review=q.review AND i.id=q.answerItem WHERE q.review=? AND q.revision=?`,
    review,
    revision,
  );
  return new Map(rows.map((r) => [r.id, r]));
}

/** What an item is about. A reopened item stands for the finished one it follows, however many times. */
export function original(db: Database, review: string, id: string): Item | ApprovalItem {
  const item = JSON.parse(
    db.one<{ payload: string }>('SELECT payload FROM items WHERE review=? AND id=?', review, id)!.payload,
  ) as Item | ApprovalItem;
  return item.kind === 'reopen' ? original(db, review, item.follows) : item;
}

function requests(db: Database, review: string, revision: number) {
  return db
    .all<{ question: string; id: string; kind: string; status: string }>(
      `SELECT i.id,i.question,i.kind,i.status FROM items i JOIN batches b
    ON b.review=i.review AND b.batchId=i.batchId WHERE i.review=? AND b.revision=?
    AND i.question IS NOT NULL AND i.kind IN ('clarify','defer','reopen')
    AND i.status NOT IN ('applied','answered')`,
      review,
      revision,
    )
    .filter(
      (row) =>
        row.kind !== 'reopen' ||
        ['clarify', 'deferred'].includes(row.status) ||
        ['clarify', 'defer'].includes(original(db, review, row.id).kind),
    );
}

export function publishQuestions(
  db: Database,
  review: string,
  revision: number,
  packet: Packet,
  _blobs: Record<string, string>,
) {
  const previous = records(db, review, revision - 1);
  const blocked = new Set(requests(db, review, revision - 1).map((r) => r.question));
  const blocks = new Map(packet.documents.flatMap((d) => d.blocks).map((b) => [b.id, b]));
  for (const question of packet.questions) {
    const block = blocks.get(question.context);
    if (!block) fail(422, 'context', 'Reference an existing context block.');
    // Hash the question definition itself (including its context block ID, prompt,
    // options, bounds, and rationale) rather than the mutable prose/assets of the
    // referenced block. Editing a section to apply an owner's answer keeps unchanged
    // answered questions settled instead of resetting them to open.
    const semanticHash = hash({ question });
    const prior = previous.get(question.id);
    const carry =
      prior &&
      prior.answerItem &&
      prior.semanticHash === semanticHash &&
      question.kind !== 'approval' &&
      !blocked.has(question.id) &&
      prior.status !== 'deferred' &&
      prior.status !== 'clarify'
        ? prior
        : undefined;
    db.run(
      'INSERT INTO questions VALUES(?,?,?,?,?,?,?,?)',
      review,
      revision,
      question.id,
      semanticHash,
      carry?.version ?? 0,
      carry ? 'answered' : 'open',
      carry?.answerItem ?? null,
      carry ? revision - 1 : null,
    );
  }
}

function valid(q: Question, a: Answer) {
  switch (a.kind) {
    case 'text':
      return q.kind === 'text' && !!a.text.trim();
    case 'custom':
      return q.kind === 'single' && q.custom && !!a.text.trim();
    case 'choice': {
      if (q.kind !== 'single' && q.kind !== 'multiple') return false;
      const n = a.values.length;
      return (
        (q.kind === 'single' ? n === 1 : n >= q.min && n <= q.max) &&
        new Set(a.values).size === n &&
        a.values.every((v) => q.options.some((o) => o.value === v))
      );
    }
    case 'dispositions':
      return (
        q.kind === 'dispositions' &&
        q.rows.length === a.rows.length &&
        new Set(a.rows.map((r) => r.id)).size === a.rows.length &&
        a.rows.every(
          (r) => q.rows.some((row) => row.id === r.id) && q.options.some((o) => o.value === r.value),
        )
      );
  }
}

function prerequisites(packet: Packet, approval: Approval) {
  const blocks = new Set(
    packet.documents.filter((d) => approval.covers.includes(d.id)).flatMap((d) => d.blocks.map((b) => b.id)),
  );
  const ids = new Set(approval.requires);
  for (const q of packet.questions)
    if (q.kind !== 'approval' && q.required && blocks.has(q.context)) ids.add(q.id);
  return ids;
}

function predicate(db: Database, h: Head, ids: Set<string>) {
  const questions: string[] = [],
    items: string[] = [],
    answers: string[] = [];
  const rows = records(db, h.review, h.head);
  for (const id of ids) {
    const q = rows.get(id);
    if (!q?.answerItem) questions.push(id);
    else {
      answers.push(q.answerItem);
      if (q.status === 'deferred' || q.status === 'clarify') items.push(q.answerItem);
    }
  }
  for (const request of requests(db, h.review, h.head)) {
    if (ids.has(request.question)) items.push(request.id);
  }
  return { questions: questions.sort(), items: items.sort(), answers };
}

// Only compare blocking IDs. Ordinary notes and delivery-only changes cannot race acceptance.
export function blockingItems(db: Database, h: Head, packet: Packet) {
  const ids = new Set<string>();
  for (const q of packet.questions) {
    if (q.kind === 'approval') for (const id of prerequisites(packet, q)) ids.add(id);
  }
  return ids.size ? canonical(predicate(db, h, ids).items) : '[]';
}

export function editable(db: Database, h: Head, packet: Packet, id: string, version: number) {
  const row = db.one<RecordRow>(
    'SELECT * FROM questions WHERE review=? AND revision=? AND id=?',
    h.review,
    h.head,
    id,
  );
  const q = packet.questions.find((q) => q.id === id);
  if (!row || !q || q.kind === 'approval')
    fail(422, 'question', 'Select a non-approval question on this revision.');
  if (row.version !== version)
    fail(409, 'questionVersion', 'Refresh the question before editing.', {
      question: id,
      questionVersion: row.version,
    });
  const approved = db.all<{ question: string }>(
    'SELECT question FROM approvals WHERE review=? AND revision=?',
    h.review,
    h.head,
  );
  for (const { question } of approved) {
    const a = packet.questions.find((candidate) => candidate.id === question);
    if (
      a?.kind === 'approval' &&
      (a.requires.includes(id) ||
        packet.documents.some((d) => a.covers.includes(d.id) && d.blocks.some((b) => b.id === q.context)))
    )
      fail(409, 'frozen', 'Publish a new revision to change an accepted scope.');
  }
  return { row, q };
}

export function checkAnswer(
  db: Database,
  h: Head,
  packet: Packet,
  id: string,
  version: number,
  answer: Answer,
  follows?: string,
) {
  const { q, row } = editable(db, h, packet, id, version);
  if (!valid(q, answer))
    fail(422, 'answer', 'Provide a complete answer using the current choices and bounds.');
  if (row.answerItem && follows !== row.answerItem)
    fail(409, 'correction', 'Link the correction to the current answer item.', {
      item: row.answerItem,
      questionVersion: row.version,
    });
}

export function accept(
  db: Database,
  h: Head,
  packet: Packet,
  cmd: Extract<Decision, { kind: 'accept' }>,
  grantId: string,
) {
  const approval = packet.questions.find((q) => q.id === cmd.question);
  if (approval?.kind !== 'approval' || approval.scope !== cmd.scope)
    fail(422, 'scope', 'Choose an approval and its matching scope.');
  if (
    db.one('SELECT 1 FROM approvals WHERE review=? AND revision=? AND scope=?', h.review, h.head, cmd.scope)
  )
    fail(409, 'approved', 'This scope has already been approved.');
  const ids = prerequisites(packet, approval);
  const { questions, items, answers } = predicate(db, h, ids);
  if (questions.length || items.length)
    fail(
      409,
      'blocked',
      'Resolve the missing answers and outstanding requests.',
      { version: h.version },
      { questions, items },
    );
  const bindings = { covers: approval.covers, answers };
  db.run(
    'INSERT INTO approvals VALUES(?,?,?,?,?,?,?,?,?,?)',
    h.review,
    h.head,
    cmd.scope,
    cmd.question,
    h.digest,
    hash(bindings),
    canonical(bindings),
    grantId,
    h.cursor + 1,
    db.at,
  );
  db.run(
    "UPDATE questions SET state='approved',version=version+1 WHERE review=? AND revision=? AND id=?",
    h.review,
    h.head,
    cmd.question,
  );
}
