import type { Store } from '../store.ts';
import type { Diagnostics } from '../diagnostics.ts';
import { randomUUID } from 'node:crypto';
import {
  canonical,
  validatePacket,
  validateBatch,
  validateDecision,
  type Packet,
  type ApprovalItem,
  type Batch,
  type Receipt,
  type Decision,
  type Changed,
} from '../../../contracts/src/index.ts';
import { type Database, type Head, fail, hash, iso } from './database.ts';
import { author, clearLease, closeReview, requireSession, revoke } from './access.ts';
import { accept, blockingItems, checkAnswer, editable, original, publishQuestions } from './questions.ts';

export type Publication = {
  workspace: string;
  path: string;
  packet: Packet;
  blobs: Record<string, string>;
  digest: string;
  base?: number;
  watch?: boolean;
  automatic?: boolean;
  watchedReview?: string;
  reopen?: boolean;
  lease?: string;
  /** Update this review from the given file, wherever its last revision came from. */
  review?: string;
  /** Start a separate review even when an open one has the same project and key. */
  fresh?: boolean;
};

/** Open reviews of the same plan at another path. Every plain HTML file has the key `legacy`, so those never match. */
function samePlan(db: Database, packet: Packet) {
  if (packet.key === 'legacy') return [];
  return db.all<{ review: string; revision: number; path: string }>(
    `SELECT r.review,r.head AS revision,r.path FROM reviews r
    JOIN revisions v ON v.review=r.review AND v.revision=r.head
    WHERE r.closed='open' AND r.key=? AND json_extract(v.packet,'$.project')=?
    ORDER BY v.at DESC,r.createdAt DESC`,
    packet.key,
    packet.project,
  );
}

function pointToExisting(db: Database, packet: Packet, code: 'missing' | 'duplicate') {
  const [latest, ...others] = samePlan(db, packet);
  if (!latest) {
    if (code === 'missing') fail(409, 'missing', 'No matching review exists at this source.');
    return;
  }
  const { review, revision } = latest;
  const more = others.length
    ? ` ${others.length} more open ${others.length === 1 ? 'review matches' : 'reviews match'}; see list.`
    : '';
  const update = `To update it from this file, run: proofsheet revise --review ${review} --base ${revision} -- SOURCE.`;
  fail(
    409,
    code,
    code === 'missing'
      ? `No review exists at this source, but open review ${review} has the same project and key.${more} ${update}`
      : `Open review ${review} already has this project and key.${more} ${update} For a separate review, add --new to open.`,
    { review, revision, path: latest.path },
  );
}

/** Find what a publication updates: the named review, or the one that owns this file. */
function target(db: Database, x: Publication): string | undefined {
  const here = db.one<{ review: string }>(
    'SELECT review FROM reviews WHERE workspace=? AND path=?',
    x.workspace,
    x.path,
  )?.review;
  if (x.review === undefined) {
    if (here && x.fresh)
      fail(409, 'source', `This file already belongs to review ${here}. Copy it to open a separate review.`, {
        review: here,
      });
    return here;
  }
  if (here && here !== x.review)
    fail(409, 'source', `This file already belongs to review ${here}. Reviews are never merged.`, {
      review: here,
    });
  if (x.base === undefined) fail(422, 'base', 'Name the revision you are updating.');
  return x.review;
}

export type Published = Pick<Head, 'review' | 'digest' | 'epoch' | 'closed'> & {
  revision: number;
  /** The review now belongs to a different file. */
  moved?: boolean;
};

// Run before staging asset bytes and repeat under the writer lock before committing.
export function checkPublication(db: Database, x: Publication) {
  const { workspace, path, digest, packet } = x;
  const prior = target(db, x);
  const review = prior ?? randomUUID();
  const h = prior !== undefined ? db.head(review) : undefined;
  const from = prior
    ? db.one<{ workspace: string; path: string }>('SELECT workspace,path FROM reviews WHERE review=?', prior)!
    : undefined;
  const moved = Boolean(from && (from.workspace !== workspace || from.path !== path));
  const changed = h?.digest !== digest;
  if (
    x.automatic &&
    (x.watchedReview !== review ||
      !h ||
      h.closed !== 'open' ||
      h.head !== x.base ||
      !db.one('SELECT review FROM watched WHERE review=? AND enabled=1', review))
  )
    fail(409, 'stale_watch', 'Refresh cancelled.');
  if (h) {
    if (h.key !== packet.key) fail(409, 'key', 'Restore the original review key or choose a new source.');
    if (h.closed === 'owner' && (x.review !== undefined || x.reopen !== true))
      fail(410, 'closed', 'Owner ended this review. Obtain explicit permission to reopen.');
    if (changed || moved || h.closed !== 'open' || x.review !== undefined) {
      if ((changed || x.base !== undefined) && x.base !== h.head)
        fail(409, 'base', 'Refresh the base revision.', { revision: h.head });
      author(db, h, x.lease);
    } else if (x.watch !== undefined && !x.automatic) author(db, h, x.lease);
  } else {
    if (x.base !== undefined || x.lease !== undefined || x.reopen) pointToExisting(db, packet, 'missing');
    if (!x.fresh) pointToExisting(db, packet, 'duplicate');
  }
  return { review, h, changed, moved };
}

export function publish(db: Database, x: Publication): Published {
  const packet = validatePacket(x.packet);
  const { workspace, path, blobs, digest } = x;
  if (
    Object.keys(blobs).length !== packet.assets.length ||
    packet.assets.some((a) => !Object.hasOwn(blobs, a.id) || !/^[a-f0-9]{64}$/.test(blobs[a.id] ?? '')) ||
    digest !== hash({ packet, blobs })
  )
    fail(422, 'digest', 'Capture all assets and recompute the packet digest.');
  return db.transaction(true, (): Published => {
    const { review, h, changed, moved } = checkPublication(db, x);
    if (h && x.watch !== undefined && !x.automatic) {
      db.run('INSERT OR REPLACE INTO watched VALUES(?,?)', review, Number(x.watch));
    }
    if (h) {
      // In the same transaction as the revision, so the two can never disagree.
      if (moved) db.run('UPDATE reviews SET workspace=?,path=? WHERE review=?', workspace, path, review);
      if (!changed && h.closed === 'open') return moved ? { ...published(h), moved } : published(h);
      const reopen = h.closed !== 'open';
      if (reopen) {
        revoke(db, review, true);
        clearLease(db, review);
      }
      db.run(
        `UPDATE reviews SET head=head+?,epoch=epoch+?,version=version+1,closed='open'
        WHERE review=? AND head=? AND epoch=?`,
        Number(changed),
        Number(reopen),
        review,
        h.head,
        h.epoch,
      );
    } else {
      db.run(
        'INSERT INTO reviews(review,workspace,path,key,createdAt) VALUES(?,?,?,?,?)',
        review,
        workspace,
        path,
        packet.key,
        db.at,
      );
      db.run('INSERT INTO watched VALUES(?,?)', review, Number(x.watch !== false));
    }
    const revision = (h?.head ?? 0) + Number(changed);
    const base = h?.head ?? null;
    if (changed) {
      db.run(
        'INSERT INTO revisions VALUES(?,?,?,?,?,?,?)',
        review,
        revision,
        digest,
        canonical(packet),
        canonical(blobs),
        base,
        db.at,
      );
      publishQuestions(db, review, revision, packet, blobs);
    }
    const current = db.head(review);
    db.event(current, review, { kind: 'revision', body: { digest, base, summary: packet.summary } });
    return { ...published(current), ...(moved ? { moved } : {}) };
  });
}

function published(h: Head): Published {
  return { review: h.review, revision: h.head, digest: h.digest, epoch: h.epoch, closed: h.closed };
}

function guard(h: Head, input: Pick<Batch, 'epoch' | 'revision' | 'digest'>, allowClosed = false) {
  if (input.epoch !== h.epoch || (!allowClosed && h.closed !== 'open'))
    fail(410, 'closed', 'Review epoch has ended. Refresh and reconcile saved work.');
  if (input.revision !== h.head || input.digest !== h.digest)
    fail(409, 'revision', 'Refresh the current revision before submitting.', {
      revision: h.head,
      digest: h.digest,
      version: h.version,
    });
}

export function receipt(db: Database, review: string, batchId: string): Receipt | undefined {
  const row = db.one<{ receipt: string }>(
    'SELECT receipt FROM batches WHERE review=? AND batchId=?',
    review,
    batchId,
  );
  return row ? (JSON.parse(row.receipt) as Receipt) : undefined;
}

// The guard is invoked only for fresh submissions, under write intent. It must
// verify staged ownership and retention synchronously and return true.
export type FileGuard = (review: string, epoch: number, files: string[], batchId: string) => boolean;

/** Only finished work can be reopened, and only its latest round, so two tabs cannot reopen it twice. */
function checkReopen(db: Database, h: Head, id: string) {
  const row = db.one<{ status: string }>('SELECT status FROM items WHERE review=? AND id=?', h.review, id)!;
  if (original(db, h.review, id).kind === 'approval')
    fail(422, 'follows', 'An approval cannot be reopened. Send a note instead.');
  if (
    !['applied', 'answered'].includes(row.status) ||
    db.one("SELECT 1 FROM items WHERE review=? AND follows=? AND kind='reopen'", h.review, id)
  )
    fail(409, 'reopen', 'This item was already reopened or is not finished. Refresh and check it.', {
      item: id,
    });
}

function checkItems(
  db: Database,
  h: Head,
  packet: Packet,
  batch: Batch,
  tools: Pick<Store, 'diagnostics' | 'boards'>,
  files?: FileGuard,
) {
  const answers = new Set<string>(),
    ids = new Set<string>();
  let message = false;
  for (const item of batch.items) {
    if (ids.has(item.id) || db.one('SELECT 1 FROM items WHERE review=? AND id=?', h.review, item.id))
      fail(409, 'item', 'Use a new ID for each item.');
    ids.add(item.id);
    if (item.follows && !db.one('SELECT 1 FROM items WHERE review=? AND id=?', h.review, item.follows))
      fail(422, 'follows', 'Link to an existing item in this review.');
    if (item.kind === 'board') {
      // Board verification runs within the same write transaction as file retention.
      tools.boards.verify(h, item.block, item.scene, item.image);
      if (files?.(h.review, h.epoch, [item.image], batch.batchId) !== true)
        fail(422, 'boardImage', 'A staged preview is required.');
      continue;
    }
    if (item.kind === 'issues') {
      tools.diagnostics.verify(h, item.issues);
      continue;
    }
    if (item.kind === 'reopen') {
      checkReopen(db, h, item.follows);
      if (item.note !== undefined && !item.note.trim()) fail(422, 'note', 'Leave out an empty note.');
      continue;
    }
    if (item.kind === 'legacy') fail(422, 'unsupported', 'This item type is unavailable.');
    if ('question' in item && item.question && !packet.questions.some((q) => q.id === item.question))
      fail(422, 'question', 'Reference a question on this revision.');
    if ('anchor' in item && item.anchor) {
      const anchor = item.anchor;
      const block = packet.documents.flatMap((d) => d.blocks).find((b) => b.id === anchor.block);
      if (!block) fail(422, 'anchor', 'Reference a block on this revision.');
      if (anchor.kind === 'region' || anchor.kind === 'element') {
        const [x = 0, y = 0, width = 0, height = 0] = anchor.bounds;
        const point = anchor.kind === 'region' && width === 0 && height === 0;
        if (
          x + width > 1.000001 ||
          y + height > 1.000001 ||
          (!point && (width <= 0 || height <= 0)) ||
          (anchor.frame !== undefined && (anchor.frame !== block.id || block.kind !== 'preview'))
        )
          fail(422, 'anchor', 'Check the frame and normalized bounds.');
      } else if (anchor.kind === 'range') {
        if (anchor.end - anchor.start !== [...anchor.quote].length)
          fail(422, 'range', 'Invalid range length.');
      } else if (anchor.kind === 'cell') {
        if (
          !('rows' in block) ||
          !block.rows.some((row) => row.id === anchor.row && row.cells.length >= anchor.column)
        )
          fail(422, 'cell', 'Unknown cell.');
      } else if (anchor.kind === 'node' && block.kind !== 'diagram')
        fail(422, 'node', 'A node requires a diagram.');
    }
    if (item.kind === 'answer') {
      if (answers.has(item.question)) fail(422, 'duplicate', 'Send only one answer per question.');
      answers.add(item.question);
      checkAnswer(db, h, packet, item.question, item.version, item.answer, item.follows);
    } else {
      if (!item.note?.trim() && (!item.files || item.kind === 'clarify' || item.kind === 'defer'))
        fail(422, 'note', 'Provide a note or a permitted attachment.');
      if (item.kind === 'comment' && !item.question && !item.anchor)
        fail(422, 'comment', 'Choose a question or anchor.');
      if (item.kind === 'message') {
        if (message) fail(422, 'message', 'Send only one Outbox message.');
        message = true;
      }
    }
  }
  for (const item of batch.items) {
    if (item.files && files?.(h.review, h.epoch, [...item.files], batch.batchId) !== true)
      fail(422, 'files', 'Confirm attachment ownership and retention for this review.');
  }
  return answers.size > 0;
}

// The host adds approvals itself. The submission schema has no such item, so feedback cannot carry one.
type Stored = Omit<Batch, 'items'> & { items: (Batch['items'][number] | ApprovalItem)[] };

/** A reopened item keeps the question of the work it reopens. */
function questionOf(db: Database, review: string, item: Stored['items'][number]): string | null {
  const about = item.kind === 'reopen' ? original(db, review, item.follows) : item;
  return ('question' in about && about.question) || null;
}

/** Save a batch and its items as outstanding work. The caller writes the matching event next. */
function store(db: Database, h: Head, batch: Stored, requestHash = hash(batch)): Receipt {
  const { review } = h;
  const { batchId, epoch, revision, items, end } = batch;
  const result: Receipt = {
    review,
    batchId,
    epoch,
    revision,
    requestHash,
    sequence: h.cursor + 1,
    storedAt: iso(db.at),
    items: items.map((i) => i.id),
    ended: end,
  };
  db.run(
    'INSERT INTO batches VALUES(?,?,?,?,?,?,?)',
    review,
    batchId,
    epoch,
    revision,
    requestHash,
    canonical(batch),
    canonical(result),
  );
  let delivery = db.one<{ last: number }>(
    'SELECT COALESCE(MAX(delivery),0) AS last FROM items WHERE review=?',
    review,
  )!.last;
  for (const [ordinal, item] of items.entries())
    db.run(
      `INSERT INTO items(review,id,batchId,ordinal,delivery,kind,question,payload,follows)
      VALUES(?,?,?,?,?,?,?,?,?)`,
      review,
      item.id,
      batchId,
      ordinal,
      ++delivery,
      item.kind,
      questionOf(db, review, item),
      canonical(item),
      'follows' in item ? (item.follows ?? null) : null,
    );
  return result;
}

/** An approval is work for the agent too, so it is delivered like any other feedback. */
function deliverApproval(db: Database, h: Head, cmd: Extract<Decision, { kind: 'accept' }>) {
  const { review, epoch, head: revision, digest } = h;
  const batch: Stored = {
    schemaVersion: 1,
    review,
    epoch,
    revision,
    digest,
    batchId: randomUUID(),
    end: false,
    items: [
      { id: randomUUID(), kind: 'approval', question: cmd.question, scope: cmd.scope, revision, digest },
    ],
  };
  const receipt = store(db, h, batch);
  db.event(h, batch.batchId, { kind: 'batch', body: { receipt, items: batch.items } });
}

export function submit(
  db: Database,
  review: string,
  input: Batch,
  tools: Pick<Store, 'diagnostics' | 'boards'>,
  files?: FileGuard,
) {
  const batch = validateBatch(input);
  if (batch.review !== review) fail(403, 'scope', 'The submission must match the authorized review.');
  const requestHash = hash(batch);
  return db.write(review, (h) => {
    const { batchId, revision, items, end } = batch;
    const prior = receipt(db, review, batchId);
    if (prior) {
      if (prior.requestHash !== requestHash)
        fail(409, 'batch', 'This batch ID already has different content.');
      return prior;
    }
    guard(h, batch);
    const { packet } = db.snapshot(review, h.head);
    const answered = checkItems(db, h, packet, batch, tools, files);
    const before = blockingItems(db, h, packet);
    const result = store(db, h, batch, requestHash);
    for (const item of items) {
      if (item.kind === 'answer')
        db.run(
          `UPDATE questions SET state='answered',version=version+1,answerItem=?,carriedFrom=NULL
        WHERE review=? AND revision=? AND id=?`,
          item.id,
          review,
          revision,
          item.question,
        );
    }
    if (answered || end || before !== blockingItems(db, h, packet)) h.version++;
    db.event(h, batchId, { kind: 'batch', body: { receipt: result, items } });
    if (end) closeReview(db, h, 'owner');
    return result;
  });
}

export function decide(
  db: Database,
  review: string,
  input: Decision,
  grantId: string,
  diagnostics: Diagnostics,
): Changed {
  const cmd = validateDecision(input);
  return db.write(review, (h) => {
    requireSession(db, h, grantId);
    return db.operation(h, 'owner', cmd.operationId, 'decision', cmd, () => {
      guard(h, cmd, cmd.kind === 'read');
      if (cmd.kind === 'dismiss') diagnostics.dismiss(h, cmd.issue);
      else if (cmd.kind === 'read') {
        if (cmd.through > h.cursor)
          fail(409, 'future', 'Read only through the visible cursor.', { cursor: h.cursor });
        if (cmd.through <= h.readSeq) return { sequence: h.cursor, version: h.version };
        h.readSeq = cmd.through;
      } else {
        if (cmd.version !== h.version)
          fail(409, 'version', 'Refresh and confirm the decision again.', { version: h.version });
        switch (cmd.kind) {
          case 'accept':
            accept(db, h, db.snapshot(review, h.head).packet, cmd, grantId);
            break;
          case 'reopenQuestion': {
            const { row } = editable(
              db,
              h,
              db.snapshot(review, h.head).packet,
              cmd.question,
              cmd.questionVersion,
            );
            if (!row.answerItem) fail(409, 'open', 'This question is already open.');
            db.run(
              `UPDATE questions SET version=version+1,state='reopened',answerItem=NULL,carriedFrom=NULL
              WHERE review=? AND revision=? AND id=?`,
              review,
              h.head,
              cmd.question,
            );
            break;
          }
          case 'reopenItem': {
            const row = db.one<{ version: number; status: string }>(
              'SELECT version,status FROM items WHERE review=? AND id=?',
              review,
              cmd.item,
            );
            if (!row) fail(404, 'item', 'Item not found.');
            if (row.version !== cmd.itemVersion || !['applied', 'answered'].includes(row.status))
              fail(409, 'itemVersion', 'Only a current completed item can be reopened.', {
                item: cmd.item,
                itemVersion: row.version,
              });
            db.run(
              `UPDATE items SET version=version+1,status='received',ackAt=NULL,replyId=NULL,reason=NULL
              WHERE review=? AND id=?`,
              review,
              cmd.item,
            );
            break;
          }
        }
        h.version++;
      }
      const result = db.event(h, cmd.operationId, {
        kind: 'decision',
        body: { command: cmd, version: h.version },
      });
      if (cmd.kind === 'accept') deliverApproval(db, h, cmd);
      return cmd.kind === 'end' ? closeReview(db, h, 'owner') : result;
    });
  });
}
