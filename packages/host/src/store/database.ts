import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { canonical, type Entry, type Packet, type State } from '../../../contracts/src/index.ts';
import { schema } from './schema.ts';

export function fail(
  status: number,
  code: string,
  message: string,
  current?: object,
  blockers?: object,
): never {
  throw Object.assign(new Error(message), { status, code, retryable: status >= 500, current, blockers });
}
export function hash(value: unknown) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}
export function iso(at: number) {
  return new Date(at).toISOString();
}
export function isId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(id);
}
export function checkCursor(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) fail(400, 'cursor', 'Supply a nonnegative integer cursor.');
}
export type Head = Pick<
  State,
  'review' | 'epoch' | 'head' | 'version' | 'closed' | 'cursor' | 'readSeq' | 'digest'
> & { key: string };
type EventData = Entry extends infer E ? (E extends Entry ? Pick<E, 'kind' | 'body'> : never) : never;

function incompatible(): never {
  fail(503, 'identity', 'Cannot verify this store version or identity. Check the private state root.');
}
function storageError(error: unknown): never {
  if (error instanceof Error && 'status' in error) throw error;
  if (
    error instanceof Error &&
    'errcode' in error &&
    typeof error.errcode === 'number' &&
    (error.errcode & 255) === 13
  )
    fail(507, 'full', 'Storage is full. Free space and reconcile the receipt before retrying.');
  fail(
    503,
    'storage',
    'Could not verify the operation. Check store availability and reconcile before retrying.',
  );
}

// The supervisor owns the verified private directory and lifetime lock.
// Create the file before SQLite opens it so the WAL also inherits private permissions.
function connect(filename: string) {
  if (filename !== ':memory:') {
    if (!filename || filename.startsWith('file:') || filename.includes('\0')) incompatible();
    const fd = openSync(filename, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.nlink !== 1 || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.())
        incompatible();
    } finally {
      closeSync(fd);
    }
  }
  return new DatabaseSync(filename);
}

export class Database {
  readonly instance = randomUUID();
  readonly serviceId: string;
  private readonly sql: DatabaseSync;
  private readonly clock: () => number;
  at = 0;

  constructor(filename: string, clock: () => number) {
    this.clock = clock;
    try {
      this.sql = connect(filename);
    } catch (error) {
      storageError(error);
    }
    try {
      this.sql.exec('PRAGMA busy_timeout=2000; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF');
      const version = this.one<{ user_version: number }>('PRAGMA user_version')?.user_version;
      if (version !== 1 && (version !== 0 || this.one('SELECT name FROM sqlite_schema'))) incompatible();
      if (version === 1) this.identity();
      const mode = this.one<{ journal_mode: string }>('PRAGMA journal_mode=WAL')?.journal_mode;
      if (mode !== 'wal' && filename !== ':memory:') incompatible();
      this.sql.exec('PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
      if (version === 0) {
        this.sql.exec(schema);
        this.run('INSERT INTO store VALUES(1,?,1,?)', randomUUID(), this.instance);
      }
      this.serviceId = this.identity().serviceId;
      this.run('UPDATE store SET instance=? WHERE singleton=1', this.instance);
      this.sql.exec('COMMIT');
    } catch (error) {
      this.sql.close();
      storageError(error);
    }
  }
  private identity() {
    const rows = this.all<{ serviceId: string; schemaVersion: number; instance: string }>(
      'SELECT * FROM store',
    );
    const row = rows[0];
    if (rows.length !== 1 || !row || row.schemaVersion !== 1 || !isId(row.serviceId)) incompatible();
    return row;
  }
  close() {
    this.sql.close();
  }
  one<T>(sql: string, ...args: SQLInputValue[]): T | undefined {
    return this.sql.prepare(sql).get(...args) as T | undefined;
  }
  all<T>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.sql.prepare(sql).all(...args) as T[];
  }
  run(sql: string, ...args: SQLInputValue[]) {
    this.sql.prepare(sql).run(...args);
  }
  transaction<T>(write: boolean, action: () => T): T {
    let began = false;
    try {
      this.sql.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
      began = true;
      const identity = this.identity();
      if (identity.serviceId !== this.serviceId || identity.instance !== this.instance) incompatible();
      this.at = this.clock();
      const result = action();
      this.sql.exec('COMMIT');
      return result;
    } catch (error) {
      if (began && this.sql.isTransaction) {
        try {
          this.sql.exec('ROLLBACK');
        } catch (failure) {
          storageError(failure);
        }
      }
      storageError(error);
    }
  }
  read<T>(id: string, action: (head: Head) => T) {
    return this.transaction(false, () => action(this.head(id)));
  }
  write<T>(id: string, action: (head: Head) => T) {
    return this.transaction(true, () => action(this.head(id)));
  }
  head(id: string): Head {
    return (
      this.one<Head>(
        `SELECT r.review,r.key,r.head,r.closed,r.version,r.epoch,r.cursor,r.readSeq,v.digest
      FROM reviews r JOIN revisions v ON v.review=r.review AND v.revision=r.head WHERE r.review=?`,
        id,
      ) ?? fail(404, 'review', 'Review not found.')
    );
  }
  snapshot(id: string, revision: number) {
    const row = this.one<{ digest: string; packet: string; blobs: string }>(
      'SELECT digest,packet,blobs FROM revisions WHERE review=? AND revision=?',
      id,
      revision,
    );
    if (!row) fail(404, 'revision', 'Revision not found.');
    return {
      digest: row.digest,
      packet: JSON.parse(row.packet) as Packet,
      blobs: JSON.parse(row.blobs) as Record<string, string>,
    };
  }
  event(h: Head, subject: string, event: EventData) {
    h.cursor++;
    this.run(
      'INSERT INTO events VALUES(?,?,?,?,?,?,?,?)',
      h.review,
      h.cursor,
      h.epoch,
      h.head,
      event.kind,
      subject,
      canonical(event.body),
      this.at,
    );
    this.run(
      'UPDATE reviews SET cursor=?,version=?,closed=?,readSeq=? WHERE review=?',
      h.cursor,
      h.version,
      h.closed,
      h.readSeq,
      h.review,
    );
    return { sequence: h.cursor, version: h.version };
  }
  operation<T>(h: Head, principal: string, id: string, method: string, input: unknown, apply: () => T): T {
    if (!isId(id)) fail(422, 'operationId', 'Provide a valid operation ID.');
    const digest = hash(input);
    const prior = this.one<{ method: string; requestHash: string; result: string }>(
      'SELECT method,requestHash,result FROM operations WHERE review=? AND principal=? AND operationId=?',
      h.review,
      principal,
      id,
    );
    if (prior) {
      if (prior.method !== method || prior.requestHash !== digest)
        fail(409, 'operation', 'Use a new operation ID for changed content.');
      return JSON.parse(prior.result) as T;
    }
    const result = apply();
    this.run(
      'INSERT INTO operations VALUES(?,?,?,?,?,?,?)',
      h.review,
      principal,
      id,
      method,
      digest,
      canonical(result),
      this.at,
    );
    return result;
  }
}
