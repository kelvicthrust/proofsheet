import { Boards } from './boards.ts';
import { Diagnostics } from './diagnostics.ts';
import type {
  Batch,
  Changed,
  Decision,
  Receipt,
  Session,
  State,
  Transcript,
} from '../../contracts/src/index.ts';
import { Database, fail } from './store/database.ts';
import * as access from './store/access.ts';
import * as views from './store/views.ts';
import * as reviewStore from './store/review.ts';
import * as delivery from './store/delivery.ts';

// Worker-local API. The transport authenticates IPC and calls authorize in
// the same synchronous turn as each protected browser operation.
export class Store {
  readonly boards: Boards;
  readonly diagnostics: Diagnostics;
  readonly serviceId: string;
  readonly #db: Database;
  get database(): Database {
    return this.#db;
  }

  constructor(filename: string, now: () => number = Date.now) {
    this.#db = new Database(filename, now);
    this.serviceId = this.#db.serviceId;
    this.boards = new Boards(this.#db);
    this.diagnostics = new Diagnostics(this.#db);
  }

  close(): void {
    this.#db.close();
  }

  open(x: reviewStore.Publication) {
    return reviewStore.publish(this.#db, x);
  }

  list(): unknown[] {
    return this.#db.transaction(false, () =>
      this.#db
        .all<{ review: string }>('SELECT review FROM reviews ORDER BY createdAt,review')
        .map(({ review }) => views.status(this.#db, this.#db.head(review))),
    );
  }

  status(review: string) {
    return this.#db.read(review, (h) => views.status(this.#db, h));
  }

  issue(review: string, origin: string): string {
    return this.#db.write(review, (h) => access.issue(this.#db, h, origin));
  }

  exchange(review: string, origin: string, grant: string): Session {
    return this.#db.transaction(true, () => access.exchange(this.#db, review, origin, grant));
  }

  authorize(review: string, origin: string, bearer: string, requestToken?: string): string {
    return this.#db.transaction(false, () =>
      access.authorize(this.#db, review, origin, bearer, requestToken),
    );
  }

  state(review: string, revision?: number): State {
    return this.#db.read(review, (h) => ({
      ...views.state(this.#db, h, revision),
      issues: this.diagnostics.view(review),
    }));
  }

  transcript(review: string, after?: number, limit?: number, through?: number): Transcript {
    return this.#db.read(review, (h) => views.transcript(this.#db, h, after, limit, through));
  }

  submit(review: string, batch: Batch, files?: reviewStore.FileGuard): Receipt {
    return reviewStore.submit(this.#db, review, batch, this, files);
  }

  receipt(review: string, batchId: string): Receipt {
    return this.#db.read(
      review,
      () =>
        reviewStore.receipt(this.#db, review, batchId) ??
        fail(404, 'receipt', 'No receipt found for this batch.'),
    );
  }

  decide(review: string, cmd: Decision, grantId: string): Changed {
    return reviewStore.decide(this.#db, review, cmd, grantId, this.diagnostics);
  }

  claim(review: string, owner: string, takeover = false): string {
    return this.#db.write(review, (h) => access.claim(this.#db, h, owner, takeover));
  }

  renew(review: string, lease: string): void {
    this.#db.write(review, (h) => {
      access.fence(this.#db, h, lease);
      this.#db.run(
        'UPDATE leases SET heartbeat=?,expiry=? WHERE review=?',
        this.#db.at,
        this.#db.at + 45_000,
        review,
      );
    });
  }

  release(review: string, lease: string): void {
    this.#db.write(review, (h) => {
      access.fence(this.#db, h, lease);
      access.clearLease(this.#db, review);
    });
  }

  resume(review: string, after?: number, poll = false) {
    return this.#db.read(review, (h) => views.resume(this.#db, h, after, poll));
  }

  ack(review: string, lease: string, operationId: string, items: delivery.Target[]) {
    return this.#db.write(review, (h) => delivery.ack(this.#db, h, lease, operationId, items));
  }

  reply(review: string, lease: string, operationId: string, input: delivery.Reply) {
    return this.#db.write(review, (h) => delivery.reply(this.#db, h, lease, operationId, input));
  }

  end(review: string, epoch: number, head: number, lease?: string) {
    return this.#db.write(review, (h) => {
      if (h.epoch !== epoch || h.head !== head)
        fail(409, 'head', 'Refresh the review before ending it.', { epoch: h.epoch, revision: h.head });
      access.author(this.#db, h, lease);
      if (h.closed === 'open') {
        h.version++;
        access.closeReview(this.#db, h, 'agent');
      }
      return { review, epoch, revision: head, closed: h.closed, version: h.version, sequence: h.cursor };
    });
  }
}
