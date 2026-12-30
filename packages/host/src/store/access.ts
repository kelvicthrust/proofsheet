import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Session } from '../../../contracts/src/index.ts';
import { type Database, type Head, fail, hash, iso } from './database.ts';

function secret() {
  return randomBytes(32).toString('base64url');
}
function denied(): never {
  fail(401, 'pair', 'Request a fresh sign-in link for this review.');
}
function matches(value: string, expected: string) {
  return typeof value === 'string' && timingSafeEqual(Buffer.from(hash(value)), Buffer.from(expected));
}

export function revoke(db: Database, review: string, all = false) {
  db.run(
    `UPDATE grants SET revokedAt=? WHERE review=? AND revokedAt IS NULL
    AND consumedAt IS NULL AND (type='pair' OR ?=1)`,
    db.at,
    review,
    Number(all),
  );
}

export const GRANT_TTL_MS = 30 * 60_000;

export function issue(db: Database, h: Head, origin: string) {
  if (!origin) fail(403, 'origin', 'A verified origin is required.');
  revoke(db, h.review);
  const token = secret();
  db.run(
    `INSERT INTO grants(review,grantId,type,epoch,origin,secretHash,issuedAt,expiry)
    VALUES(?,?,'pair',?,?,?,?,?)`,
    h.review,
    randomUUID(),
    h.epoch,
    origin,
    hash(token),
    db.at,
    db.at + GRANT_TTL_MS,
  );
  return token;
}

function lookup(db: Database, review: string, origin: string, type: 'pair' | 'session', token: string) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) denied();
  return (
    db.one<{ grantId: string; epoch: number; requestHash: string | null }>(
      `
    SELECT g.grantId,g.epoch,g.requestHash FROM grants g JOIN reviews r
    ON g.review=r.review AND g.epoch=r.epoch
    WHERE g.review=? AND g.origin=? AND g.type=? AND g.secretHash=?
    AND g.consumedAt IS NULL AND g.revokedAt IS NULL AND g.issuedAt<=? AND g.expiry>?`,
      review,
      origin,
      type,
      hash(token),
      db.at,
      db.at,
    ) ?? denied()
  );
}

/** Only someone holding the link itself can learn that it was used. */
function spent(db: Database, review: string, origin: string, grant: string) {
  return (
    typeof grant === 'string' &&
    db.one(
      `SELECT 1 FROM grants WHERE review=? AND origin=? AND type='pair' AND secretHash=?
      AND consumedAt IS NOT NULL`,
      review,
      origin,
      hash(grant),
    ) !== undefined
  );
}

export function exchange(db: Database, review: string, origin: string, grant: string): Session {
  if (spent(db, review, origin, grant)) fail(401, 'used', 'This sign-in link was already used.');
  const { grantId, epoch } = lookup(db, review, origin, 'pair', grant);
  db.run('UPDATE grants SET consumedAt=? WHERE review=? AND grantId=?', db.at, review, grantId);
  const bearer = secret(),
    requestToken = secret(),
    expiry = db.at + 43_200_000;
  db.run(
    `INSERT INTO grants(review,grantId,type,epoch,origin,secretHash,requestHash,issuedAt,expiry)
    VALUES(?,?,'session',?,?,?,?,?,?)`,
    review,
    randomUUID(),
    epoch,
    origin,
    hash(bearer),
    hash(requestToken),
    db.at,
    expiry,
  );
  return { serviceId: db.serviceId, review, epoch, bearer, requestToken, expiresAt: iso(expiry) };
}

export function authorize(
  db: Database,
  review: string,
  origin: string,
  bearer: string,
  requestToken?: string,
) {
  const grant = lookup(db, review, origin, 'session', bearer);
  if (requestToken !== undefined && (!grant.requestHash || !matches(requestToken, grant.requestHash)))
    fail(403, 'requestToken', 'A matching request token is required.');
  return grant.grantId;
}

export function requireSession(db: Database, h: Head, grantId: string) {
  if (
    !db.one(
      `SELECT 1 FROM grants WHERE review=? AND grantId=? AND type='session'
    AND epoch=? AND revokedAt IS NULL AND issuedAt<=? AND expiry>?`,
      h.review,
      grantId,
      h.epoch,
      db.at,
      db.at,
    )
  )
    denied();
}

type Lease = { generation: number; owner: string; secretHash: string; heartbeat: number; expiry: number };
export function active(db: Database, h: Head) {
  return db.one<Lease>(
    `SELECT generation,owner,secretHash,heartbeat,expiry FROM leases
    WHERE review=? AND epoch=? AND instance=? AND heartbeat<=? AND expiry>?`,
    h.review,
    h.epoch,
    db.instance,
    db.at,
    db.at,
  );
}

export function claim(db: Database, h: Head, owner: string, takeover: boolean) {
  if (typeof owner !== 'string' || !owner.trim() || owner.trim().toLowerCase() === 'none')
    fail(422, 'owner', 'Provide a valid listener label (cannot be empty or "none").');
  if (active(db, h) && takeover !== true)
    fail(409, 'claimed', 'A listener is active. Request takeover explicitly.');
  const prior = db.one<{ generation: number }>('SELECT generation FROM leases WHERE review=?', h.review);
  const generation = (prior?.generation ?? 0) + 1;
  const lease = generation + '.' + secret();
  db.run(
    `INSERT INTO leases VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(review) DO UPDATE SET
    generation=excluded.generation,epoch=excluded.epoch,instance=excluded.instance,owner=excluded.owner,
    secretHash=excluded.secretHash,heartbeat=excluded.heartbeat,expiry=excluded.expiry`,
    h.review,
    generation,
    h.epoch,
    db.instance,
    owner,
    hash(lease),
    db.at,
    db.at + 45_000,
  );
  return lease;
}

export function fence(db: Database, h: Head, lease: string) {
  const holder = active(db, h);
  if (!holder || !matches(lease, holder.secretHash) || !lease.startsWith(holder.generation + '.'))
    fail(409, 'lease', 'Listener expired or replaced. Resume before writing.');
  return holder.generation;
}

// Local authors can revise unclaimed work. A supplied stale handle never falls back to author privileges.
export function author(db: Database, h: Head, lease?: string) {
  if (lease !== undefined) fence(db, h, lease);
  else if (active(db, h)) fail(409, 'lease', 'Use the current listener handle.');
}
export function clearLease(db: Database, review: string) {
  db.run('UPDATE leases SET secretHash=NULL,heartbeat=NULL,expiry=NULL WHERE review=?', review);
}
export function closeReview(db: Database, h: Head, actor: 'owner' | 'agent') {
  h.closed = actor;
  revoke(db, h.review);
  return db.event(h, h.review, { kind: 'closure', body: { actor, epoch: h.epoch } });
}
