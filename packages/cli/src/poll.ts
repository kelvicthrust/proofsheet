// One bounded foreground wait for feedback, under a lease the caller holds.

import { setTimeout as delay } from 'node:timers/promises';
import type { Call } from './client.ts';
import { statusOf } from './errors.ts';

export const MAX_WAIT_MS = 300_000;

export type Work = {
  review: string;
  closed: unknown;
  items: { status?: string }[];
  [field: string]: unknown;
};

export type WaitResult = {
  status: 'items' | 'idle' | 'ended' | 'replaced' | 'disconnected' | 'interrupted';
  /** Whether the caller still holds the lease and must ack, reply or release. */
  retained: boolean;
  work?: Work;
};

export type WaitOptions = {
  call: Call;
  review: string;
  lease: string;
  timeoutMs: number;
  signal?: AbortSignal;
  intervalMs?: number;
  heartbeatMs?: number;
  disconnectMs?: number;
};

function isOpen(closed: unknown): boolean {
  return closed === false || closed === 'open' || closed === null || closed === undefined;
}

// Deferred and clarify items wait on the reviewer, so they do not end a wait.
function hasNewWork(work: Work): boolean {
  return work.items.some((item) => item.status !== 'deferred' && item.status !== 'clarify');
}

export async function waitForWork(options: WaitOptions): Promise<WaitResult> {
  const { call, review, lease, signal } = options;
  const interval = options.intervalMs ?? 1_000;
  const heartbeat = options.heartbeatMs ?? 15_000;
  const deadline = Date.now() + options.timeoutMs;
  let beat = Date.now();
  let seen = false,
    detachedAt: number | undefined;

  // False once another holder has replaced this lease.
  async function fenced(command: 'renew' | 'release'): Promise<boolean> {
    try {
      await call(command, { review, lease });
      return true;
    } catch (error) {
      const status = statusOf(error);
      if (status === 409 || status === 403) return false;
      // An ended epoch shows up as closed in the next snapshot.
      if (status === 410) return true;
      throw error;
    }
  }
  const replaced: WaitResult = { status: 'replaced', retained: false };

  for (;;) {
    const work = (await call('resume', { review, poll: true })) as Work;
    if (!isOpen(work.closed)) {
      // Terminal items are delivered with the end marker and can still be answered.
      if (work.items.length > 0)
        return (await fenced('renew')) ? { status: 'ended', retained: true, work } : replaced;
      if (!(await fenced('release'))) return replaced;
      return { status: 'ended', retained: false, work };
    }
    if (hasNewWork(work)) {
      return (await fenced('renew')) ? { status: 'items', retained: true, work } : replaced;
    }
    if (typeof work.browsers === 'number' && work.browsers > 0) {
      seen = true;
      detachedAt = undefined;
    } else if (seen && options.disconnectMs !== undefined) {
      detachedAt ??= Date.now();
      if (Date.now() - detachedAt >= options.disconnectMs) {
        return (await fenced('release')) ? { status: 'disconnected', retained: false, work } : replaced;
      }
    }
    const remaining = deadline - Date.now();
    if (signal?.aborted || remaining <= 0) {
      const status = signal?.aborted ? 'interrupted' : 'idle';
      return (await fenced('release')) ? { status, retained: false, work } : replaced;
    }
    try {
      await delay(Math.min(interval, remaining), undefined, signal ? { signal } : {});
    } catch {
      continue;
    }
    if (Date.now() - beat >= heartbeat) {
      if (!(await fenced('renew'))) return replaced;
      beat = Date.now();
    }
  }
}
