// IndexedDB queue. Every write compares a stamp so a stale tab cannot silently win.
import { openDB, type IDBPDatabase } from 'idb';
import type { Receipt } from '../../contracts/src/index.ts';
import type { FileRef } from './attachments.ts';
import { newDraft, settle, type Draft, type Reserved } from './drafts.ts';

export type Stored<T> = { stamp: string; data: T };
export type Message = { text: string; from: number; to: number; files?: FileRef[]; follows?: string };
export type Pending = {
  batchId: string;
  epoch: number;
  revision: number;
  body: string;
  reserved: Reserved[];
  message: string;
  attempts: number;
  /** Every image the frozen body names, and the ones that belong to the Outbox message. */
  files?: FileRef[];
  messageFiles?: FileRef[];
  messageId?: string;
  originalMessage?: Message;
  end?: boolean;
  /** Request host-verified pickup automatically once this batch commits if no listener is active. */
  notifyBinding?: string;
};
export type Sent = { receipt: Receipt; message: string; reserved: Reserved[]; body: string };
/** Image bytes, stored once per review and digest. Drafts hold references. */
export type FileBytes = { bytes: ArrayBuffer; mediaType: string };
export type Put = [key: string, value: FileBytes];

/** IDs cannot contain "|", so prefixes never collide across reviews. */
export const keyOf = (...parts: (string | number)[]) => parts.join('|');

let opening: Promise<IDBPDatabase> | undefined;
const database = () =>
  (opening ??= openDB('proofsheet', 1, {
    upgrade(db) {
      db.createObjectStore('kv');
    },
  }));

export async function list<T>(prefix: string): Promise<[string, Stored<T>][]> {
  const tx = (await database()).transaction('kv');
  const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
  const [keys, values] = await Promise.all([tx.store.getAllKeys(range), tx.store.getAll(range)]);
  return keys.map((key, i) => [String(key), values[i] as Stored<T>]);
}

export async function getFile(key: string): Promise<FileBytes | undefined> {
  return (await (await database()).get('kv', key)) as FileBytes | undefined;
}

/** Referenced bytes commit in the same transaction as the record that names them. */
export async function swap<T>(
  key: string,
  expected: string | undefined,
  next: Stored<T> | null,
  puts: Put[] = [],
  required: string[] = [],
): Promise<{ ok: boolean; current?: Stored<T> }> {
  const tx = (await database()).transaction('kv', 'readwrite', { durability: 'strict' });
  const current = (await tx.store.get(key)) as Stored<T> | undefined;
  const ok = current?.stamp === expected;
  if (ok) {
    for (const at of required) {
      if (!puts.some(([k]) => k === at) && !(await tx.store.count(at))) {
        await tx.done;
        throw new Error('An image was removed in another tab. Attach it again.');
      }
    }
    for (const [at, value] of puts) await tx.store.put(value, at);
    if (next) await tx.store.put(next, key);
    else await tx.store.delete(key);
  }
  await tx.done;
  return { ok, current };
}

/** Deletes bytes that no draft, message or unsent batch of this review still names. */
export async function sweep(serviceId: string, review: string): Promise<void> {
  const tx = (await database()).transaction('kv', 'readwrite');
  const range = (type: string) =>
    IDBKeyRange.bound(`${keyOf(type, serviceId, review)}|`, `${keyOf(type, serviceId, review)}|\uffff`);
  const used = new Set<string>();
  const keep = (files: FileRef[] | undefined) => files?.forEach((f) => used.add(f.digest));
  for (const record of (await tx.store.getAll(range('draft'))) as Stored<Draft>[]) {
    keep(record.data.files);
    keep(record.data.queued?.fields.files);
  }
  for (const record of (await tx.store.getAll(range('message'))) as Stored<Message>[])
    keep(record.data.files);
  for (const record of (await tx.store.getAll(range('pending'))) as Stored<Pending>[])
    keep(record.data.files);
  for (const key of await tx.store.getAllKeys(range('file'))) {
    if (!used.has(String(key).split('|').at(-1)!)) await tx.store.delete(key);
  }
  await tx.done;
}

/** Reserves the exact draft versions and persists the request bytes before anything is sent. */
export async function reserve(input: {
  pendingKey: string;
  pending: Stored<Pending>;
  guards: { key: string; stamp: string }[];
  messageKey: string;
  messageStamp: string | undefined;
  fileKeys: string[];
  nextMessageStamp: string;
}): Promise<boolean> {
  const tx = (await database()).transaction('kv', 'readwrite', { durability: 'strict' });
  let ok = !(await tx.store.get(input.pendingKey));
  for (const guard of input.guards) {
    ok &&= ((await tx.store.get(guard.key)) as Stored<Draft> | undefined)?.stamp === guard.stamp;
  }
  const message = (await tx.store.get(input.messageKey)) as Stored<Message> | undefined;
  ok &&= message?.stamp === input.messageStamp;
  for (const at of input.fileKeys) ok &&= (await tx.store.count(at)) === 1;
  if (ok) {
    await tx.store.put(input.pending, input.pendingKey);
    // New typing from here on belongs to the next batch.
    await tx.store.put(
      { stamp: input.nextMessageStamp, data: { text: '', from: 0, to: 0 } },
      input.messageKey,
    );
  }
  await tx.done;
  return ok;
}

/** A crash after this transaction forces a receipt lookup before any replay. */
export async function beginAttempt(key: string, batchId: string): Promise<Pending | undefined> {
  const tx = (await database()).transaction('kv', 'readwrite', { durability: 'strict' });
  const record = (await tx.store.get(key)) as Stored<Pending> | undefined;
  const pending = record?.data.batchId === batchId ? record.data : undefined;
  if (pending)
    await tx.store.put(
      { stamp: crypto.randomUUID(), data: { ...pending, attempts: pending.attempts + 1 } },
      key,
    );
  await tx.done;
  return pending;
}

export async function commitReceipt(input: {
  pendingKey: string;
  batchId: string;
  receiptKey: string;
  sent: { receipt: Receipt };
  draftKey: (key: string) => string;
}): Promise<boolean> {
  const tx = (await database()).transaction('kv', 'readwrite', { durability: 'strict' });
  const pending = (await tx.store.get(input.pendingKey)) as Stored<Pending> | undefined;
  if (pending?.data.batchId === input.batchId) {
    for (const reserved of pending.data.reserved) {
      const key = input.draftKey(reserved.key);
      const draft = (await tx.store.get(key)) as Stored<Draft> | undefined;
      if (!draft) continue;
      const next = settle(draft.data, reserved);
      if (next) await tx.store.put({ stamp: crypto.randomUUID(), data: next }, key);
      else await tx.store.delete(key);
    }
    const { message, reserved, body } = pending.data;
    await tx.store.put(
      { stamp: crypto.randomUUID(), data: { receipt: input.sent.receipt, message, reserved, body } },
      input.receiptKey,
    );
    await tx.store.delete(input.pendingKey);
  }
  await tx.done;
  return pending?.data.batchId === input.batchId;
}

/** A rejection must never splice a message or its images into unrelated newer typing. */
export async function release(pendingKey: string, batchId: string, messageKey: string): Promise<boolean> {
  const tx = (await database()).transaction('kv', 'readwrite', { durability: 'strict' });
  const pending = (await tx.store.get(pendingKey)) as Stored<Pending> | undefined;
  if (pending?.data.batchId === batchId) {
    const returned = pending.data.messageFiles ?? [];
    if (pending.data.message || returned.length) {
      const current = (await tx.store.get(messageKey)) as Stored<Message> | undefined;
      const text = pending.data.message;
      const original: Message = pending.data.originalMessage ?? {
        text,
        from: text.length,
        to: text.length,
        files: returned,
      };
      if (current && (current.data.text || current.data.files?.length)) {
        const key = `n:${crypto.randomUUID()}`;
        const draft = newDraft(key, pending.data.revision, {
          where: 'Returned Outbox message',
          note: original.text,
          files: original.files,
          follows: original.follows,
        });
        await tx.store.add(
          { stamp: crypto.randomUUID(), data: draft },
          keyOf(messageKey.replace(/^message\|/, 'draft|'), key),
        );
        if (current.data.follows && current.data.follows === pending.data.messageId) {
          await tx.store.put(
            { stamp: crypto.randomUUID(), data: { ...current.data, follows: undefined } },
            messageKey,
          );
        }
      } else {
        await tx.store.put({ stamp: crypto.randomUUID(), data: original }, messageKey);
      }
    }
    await tx.store.delete(pendingKey);
  }
  await tx.done;
  return pending?.data.batchId === batchId;
}
