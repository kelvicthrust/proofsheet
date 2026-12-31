import type {
  ApprovalItem,
  State,
  Entry,
  Transcript,
  Receipt,
  Item,
  Packet,
} from '../../../contracts/src/index.ts';
import { type Database, type Head, checkCursor, fail, iso } from './database.ts';
import { active } from './access.ts';
import { original } from './questions.ts';

type QuestionState = State['questions'][number];
type AnswerState = Extract<QuestionState, { state: 'answered' }>['answer'];
type QuestionRow = {
  id: string;
  version: number;
  state: QuestionState['state'];
  payload: string;
  batchId: string;
  revision: number;
  status: AnswerState['status'];
  itemVersion: number;
};
function questions(db: Database, review: string, revision: number, packet: Packet): QuestionState[] {
  const rows = db.all<QuestionRow>(
    `SELECT q.id,q.version,q.state,i.payload,i.batchId,b.revision,
    i.status,i.version AS itemVersion FROM questions q
    LEFT JOIN items i ON i.review=q.review AND i.id=q.answerItem
    LEFT JOIN batches b ON b.review=i.review AND b.batchId=i.batchId
    WHERE q.review=? AND q.revision=?`,
    review,
    revision,
  );
  const lookup = new Map(rows.map((q) => [q.id, q]));
  return packet.questions.map(({ id }): QuestionState => {
    const { version, state, payload, batchId, revision: source, status, itemVersion } = lookup.get(id)!;
    if (state !== 'answered') return { id, state, version };
    const item = JSON.parse(payload) as Extract<Item, { kind: 'answer' }>;
    return {
      id,
      state,
      version,
      answer: {
        itemId: item.id,
        batchId,
        revision: source,
        status,
        itemVersion,
        value: item.answer,
        ...(item.note !== undefined ? { note: item.note } : {}),
        ...(item.files ? { files: item.files } : {}),
      },
    };
  });
}

type OpenItem = State['openItems'][number];
const outstanding = `FROM items i JOIN batches b ON b.review=i.review AND b.batchId=i.batchId
  WHERE i.review=? AND i.status NOT IN ('answered','applied')`;

function presence(db: Database, h: Head, busy: boolean): State['presence'] {
  const holder = active(db, h);
  return {
    listener: holder ? (busy ? 'busy' : 'waiting') : 'absent',
    heartbeat: holder ? iso(holder.heartbeat) : null,
    browsers: 0,
  };
}

export function state(db: Database, h: Head, revision = h.head): State {
  const { review, epoch, head, version, closed, cursor, readSeq } = h;
  if (!Number.isSafeInteger(revision) || revision < 1) fail(400, 'revision', 'Specify a positive revision.');
  const { digest, packet, blobs } = db.snapshot(review, revision);
  for (const asset of packet.assets) asset.path = 'asset/' + asset.id;
  const approvals = db
    .all<{ scope: string; revision: number; digest: string; at: number }>(
      'SELECT scope,revision,digest,at FROM approvals WHERE review=? AND revision=? ORDER BY sequence',
      review,
      revision,
    )
    .map((row) => ({ ...row, at: iso(row.at) }));
  const openItems = db
    .all<{
      id: string;
      batchId: string;
      revision: number;
      kind: string;
      question: string | null;
      status: string;
      version: number;
    }>(
      `SELECT i.id,i.batchId,b.revision,i.kind,i.question,i.status,i.version ${outstanding} ORDER BY i.delivery`,
      review,
    )
    .map(({ question, ...row }) => (question === null ? row : { ...row, question }) as OpenItem);
  const unreadCount = db.one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM events WHERE review=? AND kind='reply' AND sequence>? AND sequence<=?",
    review,
    readSeq,
    cursor,
  )!.n;
  return {
    serviceId: db.serviceId,
    review,
    epoch,
    revision,
    head,
    digest,
    version,
    closed,
    packet,
    blobs,
    questions: questions(db, review, revision, packet),
    openItems,
    approvals,
    cursor,
    readSeq,
    unreadCount,
    presence: presence(db, h, openItems.length > 0),
    issues: [],
    recontact: { mode: 'copy', state: 'idle' },
  };
}

export function transcript(db: Database, h: Head, after = 0, limit = 100, through = h.cursor): Transcript {
  checkCursor(after);
  checkCursor(through);
  if (after > h.cursor || through > h.cursor)
    fail(410, 'cursor', 'Refresh the snapshot to recover the cursor.', { cursor: h.cursor });
  if (after > through || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    fail(400, 'page', 'Supply ordered cursors and a page size between 1 and 100.');
  const rows = db.all<{
    sequence: number;
    epoch: number;
    revision: number;
    kind: string;
    subject: string;
    body: string;
    at: number;
  }>(
    `SELECT sequence,epoch,revision,kind,subject,body,at FROM events
      WHERE review=? AND sequence>? AND sequence<=? ORDER BY sequence LIMIT ?`,
    h.review,
    after,
    through,
    limit + 1,
  );
  const entries = rows
    .slice(0, limit)
    .map((row) => ({ ...row, body: JSON.parse(row.body), at: iso(row.at) }) as Entry);
  const next = entries.at(-1)?.sequence ?? after;
  if (next !== after + entries.length || (next < through && rows.length <= limit))
    fail(410, 'cursor', 'Refresh the snapshot to recover the cursor.', { cursor: h.cursor });
  return { entries, next, more: rows.length > limit };
}

export function status(db: Database, h: Head) {
  const { review, key, head, epoch, version, digest, closed, cursor } = h;
  const counts = { received: 0, acknowledged: 0, clarify: 0, deferred: 0, applied: 0, answered: 0 };
  for (const row of db.all<{ status: keyof typeof counts; n: number }>(
    'SELECT status,COUNT(*) AS n FROM items WHERE review=? GROUP BY status',
    review,
  ))
    counts[row.status] = row.n;
  const count = counts.received + counts.acknowledged + counts.clarify + counts.deferred;
  const { listener, heartbeat } = presence(db, h, count > 0);
  const holder = active(db, h);
  return {
    serviceId: db.serviceId,
    protocol: 1,
    review,
    key,
    revision: head,
    head,
    epoch,
    version,
    digest,
    closed,
    cursor,
    count,
    counts,
    listener,
    heartbeat,
    owner: holder?.owner ?? null,
    generation: holder?.generation ?? null,
  };
}

type Delivery = {
  id: string;
  version: number;
  status: OpenItem['status'];
  delivery: number;
  payload: string;
  receipt: string;
  revision: number;
  batchId: string;
  question: string | null;
  reason: string | null;
};

export function resume(db: Database, h: Head, after = 0, poll = false) {
  // Parked work stays visible on resume and on terminal delivery.
  const eligible = poll && h.closed === 'open' ? "AND i.status IN ('received','acknowledged')" : '';
  checkCursor(after);
  const rows = db.all<Delivery>(
    `SELECT i.id,i.version,i.status,i.delivery,i.payload,b.receipt,b.revision,i.batchId,i.question,i.reason
    ${outstanding} ${eligible} AND i.delivery>? ORDER BY i.delivery LIMIT 101`,
    h.review,
    after,
  );
  const items = rows.slice(0, 100).map((row) => {
    const { id, version, status, delivery, revision, batchId, question } = row;
    const body = JSON.parse(row.payload) as Item | ApprovalItem;
    const about = body.kind === 'reopen' ? original(db, h.review, id) : body;
    const block = 'anchor' in about ? about.anchor?.block : undefined;
    return {
      id,
      version,
      status,
      delivery,
      revision,
      batchId,
      body,
      receipt: JSON.parse(row.receipt) as Receipt,
      ...(row.reason !== null ? { reason: row.reason } : {}),
      // The agent may not have the earlier text at hand, so a reopened item brings it along.
      ...(body.kind === 'reopen' ? { original: about } : {}),
      context: { revision, ...(question ? { question } : {}), ...(block ? { block } : {}) },
    };
  });
  const more = rows.length > 100;
  return {
    ...status(db, h),
    items,
    next: items.at(-1)?.delivery ?? after,
    more,
    terminal: h.closed !== 'open' && !more,
  };
}
