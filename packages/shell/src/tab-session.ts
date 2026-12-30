// Lets a tab that has no usable link borrow the sign-in of another open tab on this origin and review.
import type { Session } from '../../contracts/src/index.ts';

const WAIT_MS = 1000;
const ASK = /^[0-9a-f]{32}$/;
const shared = (review: string) => `proofsheet:${review}:sign-in`;
const available = typeof BroadcastChannel !== 'undefined';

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

/** Answers other tabs until stopped. `current` returns only a sign-in the host has verified. */
export function shareSession(review: string, current: () => Session | null): () => void {
  if (!available) return () => {};
  const requests = new BroadcastChannel(shared(review));
  requests.onmessage = ({ data }) => {
    const session = current();
    if (typeof data !== 'string' || !ASK.test(data) || !usable(session, review)) return;
    // The reply goes only to the channel the asking tab named, never to every open tab.
    const reply = new BroadcastChannel(`${shared(review)}:${data}`);
    reply.postMessage(session);
    reply.close();
  };
  return () => requests.close();
}

/** Resolves with the first open tab's sign-in, or null when none answers in time. */
export function borrowSession(review: string): Promise<Session | null> {
  if (!available) return Promise.resolve(null);
  return new Promise((resolve) => {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
    const requests = new BroadcastChannel(shared(review));
    const reply = new BroadcastChannel(`${shared(review)}:${id}`);
    const finish = (session: Session | null) => {
      clearTimeout(timer);
      requests.close();
      reply.close();
      resolve(session);
    };
    const timer = setTimeout(() => finish(null), WAIT_MS);
    reply.onmessage = ({ data }) => {
      if (usable(data, review)) finish(data);
    };
    requests.postMessage(id);
  });
}
