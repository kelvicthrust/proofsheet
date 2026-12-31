import { parentPort, workerData } from 'node:worker_threads';
import { join } from 'node:path';
import { checkPublication } from './store/review.ts';
import { Store } from './store.ts';
import { fail, validateReconnect } from '../../contracts/src/index.ts';
import { isId } from './store/database.ts';
import { Pickup } from './pickup.ts';
import { createAdapters, type PickupConfig } from './pickup/exec.ts';
import { checkObject, objectPath } from './objects.ts';
import { catalog } from './boards/libraries.ts';
import { backupState, removeReview } from './store/maintenance.ts';

const root: string = workerData.root;
const port = parentPort!;
const store = new Store(join(root, 'proofsheet.sqlite'));
const db = store.database;
const pickup = new Pickup(db, createAdapters(workerData.pickup as PickupConfig | undefined));
const boards = store.boards;
db.transaction(true, () =>
  db.run(
    'CREATE TABLE IF NOT EXISTS uploads(review TEXT,epoch INTEGER,digest TEXT,size INTEGER,type TEXT,width INTEGER,height INTEGER,expires INTEGER,batchId TEXT,PRIMARY KEY(review,epoch,digest)) STRICT',
  ),
);
function locate(a: any): string {
  if (isId(a.review)) return a.review;
  if (typeof a.workspace === 'string' && typeof a.path === 'string') {
    const match = db.transaction(false, () =>
      db.one<{ review: string }>(
        'SELECT review FROM reviews WHERE workspace=? AND path=?',
        a.workspace,
        a.path,
      ),
    );
    if (match) return match.review;
  }
  fail(404, 'review', 'Review not found.');
}
async function local(op: string, a: any) {
  if (op === 'close') {
    store.close();
    return;
  }
  if (op === 'list') return store.list();
  if (op === 'backup') return backupState(db, root, String(a.out ?? ''));
  if (op === 'idle')
    return db.transaction(false, () => !db.one("SELECT review FROM reviews WHERE closed='open' LIMIT 1"));
  if (op === 'checkPublication') {
    db.transaction(false, () => checkPublication(db, a));
    return;
  }
  if (op === 'open') {
    // Removal can reclaim a shared object between async staging and this writer turn.
    for (const digest of Object.values(a.blobs as Record<string, string>)) checkObject(root, digest);
    return store.open(a);
  }
  const r = locate(a);
  switch (op) {
    case 'remove':
      return removeReview(db, root, r, typeof a.confirm === 'string' ? a.confirm : undefined);
    case 'status':
      return store.status(r);
    case 'source':
      return db.read(r, () =>
        db.one(
          "SELECT path,workspace,head AS base FROM reviews JOIN watched USING(review) WHERE enabled=1 AND closed='open' AND review=?",
          r,
        ),
      );
    case 'bindSource': {
      const proof = await pickup.prove(r, a.caller ?? {}, a.only ?? 'auto');
      // The adapter may have been inspecting a caller while another move committed.
      const current = db.read(r, () =>
        db.one('SELECT 1 FROM reviews WHERE review=? AND workspace=? AND path=?', r, a.workspace, a.path),
      );
      if (!current) fail(409, 'source', 'The review moved again before this chat could be linked.');
      return pickup.bind(r, proof, a.move === true);
    }
    case 'contact':
      return pickup.view(r);
    case 'unbind':
      pickup.unbind(r);
      return { unbound: true };
    case 'pickup':
      return pickup.pickup(r, a.input ?? {});
    case 'link':
      return { review: r, grant: store.issue(r, a.origin) };
    case 'claim':
      return { review: r, lease: store.claim(r, a.owner, a.takeover) };
    case 'renew':
      store.renew(r, a.lease);
      return store.status(r);
    case 'release':
      store.release(r, a.lease);
      return { released: true };
    case 'resume': {
      const page = store.resume(r, a.after, a.poll === true);
      return {
        ...page,
        items: page.items.map((item) => ({
          ...item,
          files: ('files' in item.body ? item.body.files : undefined)?.map((hash) => ({
            digest: hash,
            path: objectPath(root, hash),
          })),
        })),
      };
    }
    case 'ack':
      return store.ack(r, a.lease, a.operationId, a.items);
    case 'reply':
      return store.reply(r, a.lease, a.operationId, a.input);
    case 'end':
      return store.end(r, a.epoch, a.head, a.lease);
    default:
      fail(400, 'command', 'Unknown command.');
  }
}
function http(op: string, a: any) {
  const r: string = a.review;
  if (op === 'exchange') return store.exchange(r, a.origin, a.body.grant);
  const id = store.authorize(r, a.origin, a.bearer, a.write ? (a.token ?? '') : undefined);
  switch (op) {
    case 'guard':
      return store.status(r);
    case 'diagnostics':
      return store.diagnostics.report(r, a.body, id);
    case 'loadBoard':
      return boards.get(r, a.key, a.revision);
    case 'saveBoard':
      return boards.save(r, a.key, a.body, id);
    case 'libraries':
      return catalog(join(root, 'excalidraw-libraries'));
    case 'state':
      return { ...store.state(r, a.revision), recontact: pickup.view(r) };
    case 'transcript':
      return store.transcript(r, a.after, a.limit, a.through);
    case 'batches':
      return store.submit(r, a.body, (review, epoch, files, batchId) => {
        let total = 0;
        for (const file of files) {
          const row = db.one<{ expires: number; batchId: string | null; size: number }>(
            'SELECT expires,batchId,size FROM uploads WHERE review=? AND epoch=? AND digest=?',
            review,
            epoch,
            file,
          );
          if (!row || (total += row.size) > 25 * 1024 * 1024 || (!row.batchId && row.expires <= db.at))
            return false;
          db.run(
            'UPDATE uploads SET batchId=? WHERE review=? AND epoch=? AND digest=?',
            batchId,
            review,
            epoch,
            file,
          );
        }
        return true;
      });
    case 'receipt':
      return store.receipt(r, a.key);
    case 'decisions':
      return store.decide(r, a.body, id);
    case 'reconnect':
      return pickup.request(r, validateReconnect(a.body), () => {
        store.authorize(r, a.origin, a.bearer, a.token ?? '');
      });
    case 'upload':
      return db.write(r, (h) => {
        if (h.closed !== 'open') fail(410, 'closed', 'Review is closed.');
        const { key, size, type, width, height } = a;
        checkObject(root, key);
        const expires = db.at + 7 * 86400000;
        db.run(
          'INSERT INTO uploads VALUES(?,?,?,?,?,?,?,?,NULL) ON CONFLICT(review,epoch,digest) DO UPDATE SET expires=excluded.expires',
          r,
          h.epoch,
          key,
          size,
          type,
          width,
          height,
          expires,
        );
        return {
          digest: key,
          size,
          mediaType: type,
          width,
          height,
          expiresAt: new Date(expires).toISOString(),
        };
      });
    case 'blob':
      return db.read(r, (h) => {
        if (
          !db.one(
            'SELECT 1 FROM revisions v,json_each(v.blobs) b WHERE v.review=? AND b.value=? LIMIT 1',
            r,
            a.key,
          ) &&
          !db.one(
            'SELECT 1 FROM uploads WHERE review=? AND digest=? AND (batchId IS NOT NULL OR (epoch=? AND expires>?)) LIMIT 1',
            r,
            a.key,
            h.epoch,
            db.at,
          )
        )
          fail(404, 'blob', 'No such file in this review.');
        return a.key;
      });
    default:
      fail(404, 'route', 'No such resource.');
  }
}
port.on('message', async ({ id, scope, op, args }) => {
  try {
    const result = await (scope === 'http' ? http(op, args) : local(op, args));
    port.postMessage({ id, result });
  } catch (error: any) {
    const { status, code, message, at, current, blockers, retryAfterMs } = error;
    port.postMessage({
      id,
      error: status
        ? { status, code, message, at, current, blockers, retryAfterMs }
        : { status: 503, code: 'host', message: 'Check host state before retrying.' },
    });
  }
});
port.postMessage({ ready: true });
