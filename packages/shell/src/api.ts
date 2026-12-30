// Owner HTTP API. Relative URLs only; credentials live in this tab's sessionStorage.
import type { Blob as StagedBlob, Session } from '../../contracts/src/index.ts';
import { borrowSession, usable } from './tab-session.ts';

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const base = (review: string) => `/v1/reviews/${encodeURIComponent(review)}`;
const slot = (review: string) => `proofsheet:${location.origin}:${review}`;

async function failure(response: Response): Promise<ApiError> {
  const body = (await response.json().catch(() => null)) as { code?: string; message?: string } | null;
  return new ApiError(
    response.status,
    body?.code ?? 'http',
    body?.message ?? `The host answered ${response.status}.`,
  );
}

export function loadSession(review: string): Session | null {
  try {
    const session: unknown = JSON.parse(sessionStorage.getItem(slot(review)) ?? 'null');
    if (usable(session, review)) return session;
  } catch {
    // An unreadable entry means pairing again.
  }
  return null;
}
export const dropSession = (review: string) => sessionStorage.removeItem(slot(review));
const saveSession = (review: string, session: Session) =>
  sessionStorage.setItem(slot(review), JSON.stringify(session));

const exchanges = new Map<string, Promise<Session>>();
/** A grant works once, so concurrent callers share one exchange. */
export function exchange(review: string, grant: string): Promise<Session> {
  let pending = exchanges.get(grant);
  if (!pending) {
    pending = (async () => {
      const response = await fetch(`${base(review)}/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant }),
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      });
      if (!response.ok) throw await failure(response);
      const session = (await response.json()) as Session;
      if (session.review !== review) throw new ApiError(401, 'mismatch', 'This link is for another review.');
      saveSession(review, session);
      return session;
    })();
    exchanges.set(grant, pending);
  }
  return pending;
}

/** Redeems the link, or continues this tab's sign-in, or borrows one from another open tab. */
export async function signIn(review: string, grant: string | null): Promise<Session> {
  let refused = new ApiError(401, 'none', 'This tab is not signed in.');
  if (grant) {
    try {
      return await exchange(review, grant);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      refused = error;
    }
  }
  const own = loadSession(review);
  if (own) return own;
  const borrowed = await borrowSession(review);
  if (!borrowed) throw refused;
  saveSession(review, borrowed);
  return borrowed;
}

export async function call(
  session: Session,
  path: string,
  init: { method?: 'PUT'; body?: string; signal?: AbortSignal; headers?: Record<string, string> } = {},
): Promise<Response> {
  const headers: Record<string, string> = { Authorization: `Bearer ${session.bearer}`, ...init.headers };
  if (init.body !== undefined) {
    headers['X-Proofsheet-Request'] = session.requestToken;
    headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(`${base(session.review)}/${path}`, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers,
    body: init.body,
    signal: init.signal,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok && response.status !== 304) throw await failure(response);
  return response;
}

/** Stages image bytes under their digest. */
export async function putBlob(
  session: Session,
  digest: string,
  bytes: ArrayBuffer,
  mediaType: string,
): Promise<StagedBlob> {
  const response = await fetch(`${base(session.review)}/blobs/${digest}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${session.bearer}`,
      'X-Proofsheet-Request': session.requestToken,
      'Content-Type': mediaType,
    },
    body: bytes,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw await failure(response);
  return (await response.json()) as StagedBlob;
}

/** Authorized blob bytes, checked against the digest that named them. */
export async function blob(session: Session, digest: string): Promise<ArrayBuffer> {
  const bytes = await (await call(session, `blobs/${digest}`)).arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') !== digest)
    throw new Error('The file does not match its digest.');
  return bytes;
}

/** Calls onEvent once per server-sent event until the stream ends. */
export async function readEvents(response: Response, onEvent: () => void): Promise<void> {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer = (buffer + value).replace(/\r\n/g, '\n');
    let end = buffer.indexOf('\n\n');
    while (end >= 0) {
      if (/^data:/m.test(buffer.slice(0, end))) onEvent();
      buffer = buffer.slice(end + 2);
      end = buffer.indexOf('\n\n');
    }
  }
}
