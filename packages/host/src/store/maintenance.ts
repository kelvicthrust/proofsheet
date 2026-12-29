// M4c maintenance: safe review removal (with preview & confirmation digest),
// consistent SQLite + blob backup, integrity verification, and rollback restore.
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  constants,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canonical } from '../../../contracts/src/index.ts';
import { active } from './access.ts';
import { type Database, fail, hash } from './database.ts';
import { checkObject, objectPath } from '../objects.ts';
import { within } from '../ingest.ts';

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function removeReview(db: Database, root: string, review: string, confirm?: string) {
  const unused: string[] = [];
  const result = db.write(review, (h) => {
    const openItems = db.one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM items WHERE review=? AND status NOT IN ('answered','applied')",
      review,
    )!.n;
    const batches = db.one<{ n: number }>('SELECT COUNT(*) AS n FROM batches WHERE review=?', review)!.n;
    const revisions = db.one<{ n: number }>('SELECT COUNT(*) AS n FROM revisions WHERE review=?', review)!.n;
    const holder = active(db, h);

    const summary = {
      review,
      epoch: h.epoch,
      version: h.version,
      cursor: h.cursor,
      head: h.head,
      closed: h.closed,
      openItems,
      batches,
      revisions,
      activeListener: Boolean(holder),
    };
    const confirmation = hash(summary);

    if (!confirm) {
      return {
        ...summary,
        confirmation,
        removed: false,
        note: 'Downloaded copies and exports cannot be recalled.',
      };
    }

    if (confirm !== confirmation)
      fail(409, 'changed', 'Review state changed since preview. Run remove without --confirm again.');
    if (h.closed === 'open') fail(409, 'open', 'End the review before removing its history.');
    if (holder) fail(409, 'listener', 'Wait for or release the active listener before removal.');
    if (openItems > 0)
      fail(409, 'outstanding', 'Resolve or account for all outstanding items before removal.');

    // Collect candidate blob digests referenced by this review before deleting its rows.
    const candidates = new Set<string>();
    for (const row of db.all<{ val: string }>(
      'SELECT DISTINCT b.value AS val FROM revisions v, json_each(v.blobs) b WHERE v.review=?',
      review,
    ))
      candidates.add(row.val);
    if (db.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='uploads'")) {
      for (const row of db.all<{ digest: string }>(
        'SELECT DISTINCT digest FROM uploads WHERE review=?',
        review,
      ))
        candidates.add(row.digest);
    }

    // Delete scoped rows in foreign-key safe order.
    const optionalTables = ['pickupAttempts', 'pickupBindings', 'uploads', 'boards', 'issues'];
    for (const table of optionalTables) {
      if (db.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", table)) {
        db.run(`DELETE FROM ${table} WHERE review=?`, review);
      }
    }
    db.run('DELETE FROM approvals WHERE review=?', review);
    db.run('DELETE FROM questions WHERE review=?', review);
    db.run('UPDATE items SET follows=NULL WHERE review=?', review);
    db.run('DELETE FROM items WHERE review=?', review);
    db.run('DELETE FROM replies WHERE review=?', review);
    db.run('DELETE FROM batches WHERE review=?', review);
    db.run('DELETE FROM events WHERE review=?', review);
    db.run('DELETE FROM operations WHERE review=?', review);
    db.run('DELETE FROM leases WHERE review=?', review);
    db.run('DELETE FROM grants WHERE review=?', review);
    db.run('DELETE FROM watched WHERE review=?', review);
    db.run('UPDATE revisions SET base=NULL WHERE review=?', review);
    db.run('DELETE FROM revisions WHERE review=?', review);
    db.run('DELETE FROM reviews WHERE review=?', review);

    // Reclaim only objects that have ZERO remaining references across ALL reviews.

    const hasUploads = Boolean(db.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='uploads'"));
    for (const digest of candidates) {
      const stillInRev = db.one(
        'SELECT 1 FROM revisions v, json_each(v.blobs) b WHERE b.value=? LIMIT 1',
        digest,
      );
      const stillInUpload = hasUploads
        ? db.one('SELECT 1 FROM uploads WHERE digest=? LIMIT 1', digest)
        : undefined;
      if (stillInRev || stillInUpload) continue;
      unused.push(objectPath(root, digest));
    }

    return {
      ...summary,
      confirmation,
      removed: true,
      reclaimedObjects: 0,
      note: 'Downloaded copies and exports cannot be recalled.',
    };
  });
  // Only after COMMIT, still in the synchronous writer turn. Failed cleanup may leave orphan bytes.
  let reclaimedObjects = 0;
  for (const path of unused) {
    try {
      if (lstatSync(path).isFile()) {
        rmSync(path);
        reclaimedObjects++;
      }
    } catch {}
  }
  return { ...result, reclaimedObjects };
}

export type BackupManifest = {
  v: 1;
  serviceId: string;
  schemaVersion: number;
  createdAt: string;
  dbDigest: string;
  objects: Record<string, { size: number }>;
};

export function backupState(db: Database, root: string, destDir: string) {
  const target = resolve(destDir);
  if (within(root, target) || within(target, root))
    fail(422, 'destination', 'Choose a backup directory outside the state root.');
  if (existsSync(target)) {
    const st = lstatSync(target);
    if (!st.isDirectory() || readdirSync(target).length > 0)
      fail(409, 'destination', 'Backup destination must be a new or empty directory.');
  } else {
    mkdirSync(target, { recursive: true, mode: 0o700 });
  }
  chmodSync(target, 0o700);
  const objectsOut = join(target, 'objects');
  mkdirSync(objectsOut, { mode: 0o700 });

  const dbOut = join(target, 'proofsheet.sqlite');
  const objects: Record<string, { size: number }> = {};

  // VACUUM INTO creates an atomic, consistent SQLite snapshot and must run outside an explicit transaction.
  const escaped = dbOut.replaceAll("'", "''");
  db.run(`VACUUM INTO '${escaped}'`);
  chmodSync(dbOut, 0o600);

  db.transaction(false, () => {
    const digests = new Set<string>();
    for (const row of db.all<{ val: string }>(
      'SELECT DISTINCT b.value AS val FROM revisions v, json_each(v.blobs) b',
    ))
      digests.add(row.val);
    if (db.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='uploads'")) {
      for (const row of db.all<{ digest: string }>('SELECT DISTINCT digest FROM uploads'))
        digests.add(row.digest);
    }

    for (const digest of [...digests].sort()) {
      const bytes = checkObject(root, digest);
      const outFile = join(objectsOut, digest);
      writeFileSync(outFile, bytes, { mode: 0o600 });
      objects[digest] = { size: bytes.length };
    }
  });

  const manifest: BackupManifest = {
    v: 1,
    serviceId: db.serviceId,
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    dbDigest: sha256File(dbOut),
    objects,
  };
  writeFileSync(join(target, 'manifest.json'), canonical(manifest), { mode: 0o600 });
  return {
    destination: target,
    serviceId: manifest.serviceId,
    dbDigest: manifest.dbDigest,
    objectCount: Object.keys(objects).length,
    manifestDigest: hash(manifest),
  };
}

export function restoreBackup(
  fromDir: string,
  targetRoot: string,
  options: { confirm?: string; rotateIdentity?: boolean } = {},
) {
  const src = resolve(fromDir);
  const dest = resolve(targetRoot);
  if (within(src, dest) || within(dest, src))
    fail(422, 'destination', 'Restore destination must be separate from the backup directory.');

  const manifestPath = join(src, 'manifest.json');
  const dbPath = join(src, 'proofsheet.sqlite');
  if (!existsSync(manifestPath) || !existsSync(dbPath))
    fail(404, 'backup', 'Backup directory is missing manifest.json or proofsheet.sqlite.');

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as BackupManifest;
  if (manifest.v !== 1 || manifest.schemaVersion !== 1)
    fail(426, 'incompatible', 'Unsupported backup version.');

  const actualDbDigest = sha256File(dbPath);
  if (actualDbDigest !== manifest.dbDigest)
    fail(422, 'corrupt', 'Backup database digest does not match manifest.');

  for (const [digest, meta] of Object.entries(manifest.objects)) {
    if (!/^[a-f0-9]{64}$/.test(digest)) fail(422, 'corrupt', 'Invalid object digest in backup manifest.');
    const objFile = join(src, 'objects', digest);
    if (!existsSync(objFile)) fail(422, 'missing_object', `Backup is missing object ${digest}.`);
    const st = lstatSync(objFile);
    if (!st.isFile()) fail(422, 'corrupt', 'Expected regular object file.');
    if (st.size !== meta.size || sha256File(objFile) !== digest)
      fail(422, 'corrupt', `Backup object ${digest} failed digest verification.`);
  }

  // Verify SQLite integrity and foreign-key constraints read-only before touching destination.
  const probe = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const store = probe.prepare('SELECT serviceId,schemaVersion FROM store WHERE singleton=1').get();
    if (
      !store ||
      store.serviceId !== manifest.serviceId ||
      store.schemaVersion !== manifest.schemaVersion ||
      probe.prepare('PRAGMA user_version').get()?.user_version !== 1
    )
      fail(422, 'corrupt', 'Store identity or version mismatch.');
    const uploads = probe.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='uploads'").get();
    const rows = probe
      .prepare(
        'SELECT DISTINCT b.value AS digest FROM revisions v,json_each(v.blobs) b' +
          (uploads ? ' UNION SELECT digest FROM uploads' : ''),
      )
      .all();
    if (
      rows.length !== Object.keys(manifest.objects).length ||
      rows.some((row) => typeof row.digest !== 'string' || !Object.hasOwn(manifest.objects, row.digest))
    )
      fail(422, 'corrupt', 'Backup manifest does not match stored object references.');
    const integrity = probe.prepare('PRAGMA integrity_check').get() as { integrity_check?: string };
    if (integrity?.integrity_check !== 'ok') fail(422, 'corrupt', 'Backup SQLite failed integrity check.');
    const fk = probe.prepare('PRAGMA foreign_key_check').all();
    if (fk.length > 0) fail(422, 'corrupt', 'Backup SQLite failed foreign key check.');
  } finally {
    probe.close();
  }

  const summary = {
    source: src,
    manifestDigest: hash(manifest),
    target: dest,
    serviceId: manifest.serviceId,
    dbDigest: manifest.dbDigest,
    objectCount: Object.keys(manifest.objects).length,
    rotateIdentity: Boolean(options.rotateIdentity),
  };
  const confirmation = hash(summary);

  if (!options.confirm) {
    return { ...summary, valid: true, confirmation, restored: false };
  }
  if (options.confirm !== confirmation)
    fail(409, 'changed', 'Backup or target changed. Run restore preview again.');
  const existing = lstatSync(dest, { throwIfNoEntry: false });
  if (existing && (!existing.isDirectory() || readdirSync(dest).length > 0))
    fail(409, 'non_empty', 'Refusing to restore over a non-empty state directory.');

  mkdirSync(dest, { recursive: true, mode: 0o700 });
  chmodSync(dest, 0o700);
  const destDb = join(dest, 'proofsheet.sqlite');
  copyFileSync(dbPath, destDb, constants.COPYFILE_EXCL);
  if (sha256File(destDb) !== manifest.dbDigest) fail(422, 'corrupt', 'Database changed during restore.');
  chmodSync(destDb, 0o600);

  const destObj = join(dest, 'objects');
  mkdirSync(destObj, { mode: 0o700 });
  for (const digest of Object.keys(manifest.objects)) {
    const out = join(destObj, digest);
    copyFileSync(join(src, 'objects', digest), out, constants.COPYFILE_EXCL);
    checkObject(dest, digest);
    chmodSync(out, 0o600);
  }

  let newServiceId = manifest.serviceId;
  if (options.rotateIdentity) {
    const restoredDb = new DatabaseSync(destDb);
    try {
      newServiceId = randomUUID();
      restoredDb.exec('BEGIN IMMEDIATE');
      restoredDb.prepare('UPDATE store SET serviceId=? WHERE singleton=1').run(newServiceId);
      restoredDb.prepare('UPDATE grants SET revokedAt=? WHERE revokedAt IS NULL').run(Date.now());
      restoredDb.exec('COMMIT');
    } finally {
      restoredDb.close();
    }
  }

  return { ...summary, valid: true, confirmation, restored: true, serviceId: newServiceId };
}
