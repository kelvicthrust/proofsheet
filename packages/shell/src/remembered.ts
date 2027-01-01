// Keeps a verified sign-in in this browser, so a closed review reopens until the sign-in expires.
// localStorage belongs to one exact origin, port included. A cookie would reach every port on the host.
import type { Session } from '../../contracts/src/index.ts';

const prefix = () => `proofsheet:${location.origin}:`;
export const slot = (review: string) => prefix() + review;

export function usable(value: unknown, review: string): value is Session {
  const s = value as Partial<Session> | null;
  return (
    typeof s === 'object' &&
    s !== null &&
    s.review === review &&
    typeof s.bearer === 'string' &&
    typeof s.requestToken === 'string' &&
    Date.parse(s.expiresAt ?? '') > Date.now()
  );
}

export function read(storage: Storage, review: string): Session | null {
  try {
    const session: unknown = JSON.parse(storage.getItem(slot(review)) ?? 'null');
    if (usable(session, review)) return session;
  } catch {
    // An unreadable entry means signing in again.
  }
  return null;
}

/** The browser may refuse storage. The review still works in this tab. */
function attempt<T>(work: (storage: Storage) => T): T | null {
  try {
    return work(localStorage);
  } catch {
    return null;
  }
}

export const remembered = (review: string) => attempt((storage) => read(storage, review));

/** Call only with a sign-in the host has verified. Another tab's longer one stays. */
export function remember(session: Session) {
  attempt((storage) => {
    const kept = read(storage, session.review);
    if (kept && Date.parse(kept.expiresAt) >= Date.parse(session.expiresAt)) return;
    storage.setItem(slot(session.review), JSON.stringify(session));
  });
}

/** Forgets this sign-in only. Another tab may have saved a newer one since. */
export function forget(session: Session) {
  attempt((storage) => {
    if (read(storage, session.review)?.bearer === session.bearer) storage.removeItem(slot(session.review));
  });
}

/** Clears sign-ins that have expired, for every review at this address. */
export function prune() {
  attempt((storage) => {
    for (const key of Object.keys(storage))
      if (key.startsWith(prefix()) && !read(storage, key.slice(prefix().length))) storage.removeItem(key);
  });
}
