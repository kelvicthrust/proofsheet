import { Worker } from 'node:worker_threads';
import { fail } from '../../contracts/src/index.ts';
import type { PickupConfig } from './pickup/exec.ts';
type Pending = { resolve: (v: any) => void; reject: (e: unknown) => void };
export async function writer(root: string, pickup?: PickupConfig) {
  const worker = new Worker(
    new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url),
    { workerData: { root, pickup } },
  );
  const pending = new Map<number, Pending>();
  let counter = 0,
    broken = false;
  const ready = Promise.withResolvers<void>();
  function lost(e: Error) {
    broken = true;
    ready.reject(e);
    for (const p of pending.values()) p.reject(e);
    pending.clear();
  }
  worker.on('error', lost);
  worker.on('exit', () => lost(new Error('Writer stopped')));
  worker.on('message', (m) => {
    if (m.ready) return ready.resolve();
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) p?.reject(Object.assign(new Error(m.error.message), m.error));
    else p?.resolve(m.result);
  });
  await ready.promise;
  async function send(scope: 'local' | 'http', op: string, args: object = {}): Promise<any> {
    if (broken || pending.size >= 256) fail(503, 'busy', 'Writer unavailable. Retry later.');
    const id = ++counter;
    const task = Promise.withResolvers<unknown>();
    worker.postMessage({ scope, id, op, args });
    pending.set(id, task);
    return task.promise;
  }
  return {
    send,
    close: async () => {
      try {
        if (!broken) await send('local', 'close');
      } finally {
        await worker.terminate();
      }
    },
  };
}
export type Writer = Awaited<ReturnType<typeof writer>>;
