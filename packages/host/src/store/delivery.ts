import { randomUUID } from 'node:crypto';
import { canonical, type Entry } from '../../../contracts/src/index.ts';
import { type Database, type Head, fail, isId } from './database.ts';
import { fence } from './access.ts';
import { blockingItems } from './questions.ts';

export type Target = { id: string; version: number };
export type Reply = {
  text: string;
  items: (Target & { outcome: string; reason?: string; revision?: number; block?: string })[];
};
type Outcome = Extract<Entry, { kind: 'reply' }>['body']['items'][number];

function only(value: unknown, allowed: string[]) {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((k) => allowed.includes(k))
  );
}
function text(value: unknown) {
  return typeof value === 'string' && value.trim().length > 0 && [...value].length <= 65536;
}

function targets(db: Database, h: Head, items: Target[], ack: boolean) {
  if (!Array.isArray(items) || items.length > 256 || (ack && !items.length))
    fail(422, 'items', 'Provide up to 256 targets and at least one for acknowledgement.');
  const seen = new Set<string>();
  for (const target of items) {
    if (
      !only(target, ack ? ['id', 'version'] : ['id', 'version', 'outcome', 'reason', 'revision', 'block']) ||
      !isId(target.id) ||
      seen.has(target.id) ||
      !Number.isSafeInteger(target.version) ||
      target.version < 1
    )
      fail(422, 'target', 'Supply each item once with its current version.');
    seen.add(target.id);
    const row = db.one<{ version: number; status: string }>(
      'SELECT version,status FROM items WHERE review=? AND id=?',
      h.review,
      target.id,
    );
    if (!row) fail(404, 'item', 'Item not found.');
    if (
      row.version !== target.version ||
      !(ack ? row.status === 'received' : ['acknowledged', 'deferred', 'clarify'].includes(row.status))
    )
      fail(409, 'itemVersion', 'Resume and check delivery state and version.', {
        item: target.id,
        itemVersion: row.version,
        status: row.status,
      });
  }
}

export function ack(db: Database, h: Head, lease: string, operationId: string, items: Target[]) {
  fence(db, h, lease);
  return db.operation(h, 'agent', operationId, 'ack', items, () => {
    targets(db, h, items, true);
    const updated = items.map(({ id, version }) => {
      db.run(
        "UPDATE items SET version=version+1,status='acknowledged',ackAt=? WHERE review=? AND id=?",
        db.at,
        h.review,
        id,
      );
      return { id, version: version + 1 };
    });
    const { sequence } = db.event(h, operationId, { kind: 'ack', body: { items: updated } });
    return { sequence, cursor: sequence, items: updated };
  });
}

function result(db: Database, h: Head, item: Reply['items'][number]): Outcome {
  const { outcome, reason, revision, block } = item;
  if (outcome !== 'applied' && outcome !== 'answered' && outcome !== 'clarify' && outcome !== 'deferred')
    fail(422, 'outcome', 'Use applied, answered, clarify or deferred.');
  if ((reason !== undefined || outcome === 'clarify' || outcome === 'deferred') && !text(reason))
    fail(422, 'reason', 'Provide a reason for clarification or deferral.');
  if (revision !== undefined || outcome === 'applied' || block !== undefined) {
    if (revision === undefined || !Number.isSafeInteger(revision) || revision < 1 || revision > h.head)
      fail(422, 'revision', 'Specify a published revision for this change.');
    if (
      block !== undefined &&
      (!isId(block) ||
        !db.snapshot(h.review, revision).packet.documents.some((d) => d.blocks.some((b) => b.id === block)))
    )
      fail(422, 'block', 'Reference a block on the specified revision.');
  }
  return { ...item, outcome, version: item.version + 1 };
}

export function reply(db: Database, h: Head, lease: string, operationId: string, input: Reply) {
  const generation = fence(db, h, lease);
  return db.operation(h, 'agent', operationId, 'reply', input, () => {
    if (!only(input, ['text', 'items']) || !text(input.text))
      fail(422, 'reply', 'Provide reply text and an item list.');
    targets(db, h, input.items, false);
    const items = input.items.map((i) => result(db, h, i));
    const replyId = randomUUID();
    const { packet } = db.snapshot(h.review, h.head);
    const before = blockingItems(db, h, packet);
    db.run(
      'INSERT INTO replies VALUES(?,?,?,?,?,?)',
      h.review,
      replyId,
      input.text,
      canonical(input.items),
      generation,
      db.at,
    );
    for (const item of items) {
      db.run(
        'UPDATE items SET version=?,status=?,replyId=?,reason=? WHERE review=? AND id=?',
        item.version,
        item.outcome,
        replyId,
        item.reason ?? null,
        h.review,
        item.id,
      );
    }
    if (before !== blockingItems(db, h, packet)) h.version++;
    const { sequence } = db.event(h, replyId, { kind: 'reply', body: { text: input.text, items } });
    return {
      replyId,
      sequence,
      cursor: sequence,
      items: items.map((i) => ({ id: i.id, version: i.version, status: i.outcome })),
    };
  });
}
