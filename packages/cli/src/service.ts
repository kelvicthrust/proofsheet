// The long-lived service: holds the lifetime lock, starts the host and serves
// authenticated local IPC until stopped or idle.

import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmod, lstat, rm } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { pickupConfigDigest } from '../../host/src/pickup/config.ts';
import type { PickupConfig } from '../../host/src/pickup/exec.ts';
import { CliError, envelope } from './errors.ts';
import { encodeFrame, FrameDecoder, PROTOCOL, VERSION } from './protocol.ts';
import { acquireLock, prepareRoot, readManifest, socketPath, writeManifest, type Manifest } from './state.ts';

export type Host = {
  port: number;
  origin: string;
  invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>;
  close: () => Promise<void>;
  idle: () => Promise<boolean>;
};

export type StartHost = (options: {
  root: string;
  port: number;
  publicOrigin?: string;
  allowedHosts?: string[];
  pickup?: PickupConfig;
}) => Promise<Host>;

export type ServiceOptions = {
  root: string;
  startHost: StartHost;
  /** Zero disables idle auto-shutdown (F7.11). */
  idleTimeoutMs: number;
  /** Explicit override of the saved port. */
  port?: number;
  /** Explicit override of the saved public origin. An empty string clears it. */
  publicOrigin?: string;
  /** Explicit additional allowed Host headers (no wildcards). */
  allowedHosts?: string[];
  /** Explicit host-local pickup binary configuration (disabled when omitted). */
  pickup?: PickupConfig;
};

export type Service = {
  port: number;
  origin: string;
  closed: Promise<void>;
  stop: () => Promise<void>;
};

const HOST_COMMANDS = new Set([
  'validate',
  'open',
  'list',
  'status',
  'link',
  'claim',
  'renew',
  'release',
  'resume',
  'ack',
  'reply',
  'end',
  'unbind',
  'pickup',
  'remove',
  'backup',
]);

const UNAUTHENTICATED_TIMEOUT_MS = 30_000;

function sameSecret(expected: string, actual: unknown): boolean {
  if (typeof actual !== 'string') return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(actual);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function removeStaleSocket(path: string): Promise<void> {
  try {
    if (!(await lstat(path)).isSocket()) {
      throw new CliError(409, 'socket_path_occupied', `Not a socket; inspect it: ${path}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  await rm(path, { force: true });
}

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

/** Resolves undefined when another process holds the service lock. */
export async function startService(options: ServiceOptions): Promise<Service | undefined> {
  const { root, startHost, idleTimeoutMs } = options;
  await prepareRoot(root);
  const path = socketPath(root);
  const lock = await acquireLock(root, 500);
  if (!lock) return undefined;

  let previous: Manifest | undefined;
  try {
    previous = await readManifest(root);
  } catch (error) {
    lock.release();
    throw error;
  }
  const savedPort = previous?.port ?? 0;
  const publicOrigin =
    options.publicOrigin === undefined ? previous?.publicOrigin : options.publicOrigin || undefined;
  const base = {
    v: 1 as const,
    instance: randomUUID(),
    pid: process.pid,
    startedAt: new Date().toISOString(),
  };
  const saved = {
    port: savedPort,
    ...(previous?.publicOrigin ? { publicOrigin: previous.publicOrigin } : {}),
  };
  const capability = randomBytes(32).toString('base64url');

  const connections = new Set<Socket>();
  const inflight = new Set<Promise<void>>();
  let host: Host | undefined;
  let stopping: Promise<void> | undefined;
  let idleSince: number | undefined;
  let finish: () => void = () => {};
  let fail: (error: unknown) => void = () => {};
  const closed = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  // stop() reports the same failure to its caller.
  closed.catch(() => {});

  async function answer(socket: Socket, frame: unknown): Promise<void> {
    const request = (typeof frame === 'object' && frame !== null ? frame : {}) as Record<string, unknown>;
    const id = typeof request.id === 'string' ? request.id : '';
    let stopRequested = false;
    let reply: Buffer;
    try {
      if (request.v !== PROTOCOL) {
        throw new CliError(426, 'incompatible_protocol', `This service speaks IPC v${PROTOCOL}`);
      }
      if (!sameSecret(capability, request.capability) || request.instance !== base.instance) {
        throw new CliError(403, 'forbidden', 'Local capability does not match this instance');
      }
      const command = String(request.command);
      let result: unknown;
      if (command === 'ping') {
        result = {
          protocol: PROTOCOL,
          version: VERSION,
          instance: base.instance,
          port: host?.port,
          origin: host?.origin,
          publicOrigin,
          pickupConfigured: Boolean(options.pickup),
          pickupDigest: pickupConfigDigest(options.pickup),
        };
      } else if (command === 'stop') {
        stopRequested = true;
        result = { stopping: true };
      } else {
        if (!HOST_COMMANDS.has(command)) {
          throw new CliError(400, 'unknown_command', `Unknown IPC command: ${command}`);
        }
        if (stopping) throw new CliError(503, 'stopping', 'The service is stopping');
        idleSince = undefined;
        const args = { ...(request.args as Record<string, unknown> | undefined) };
        for (const key of ['review', 'epoch', 'lease']) {
          if (request[key] !== undefined) args[key] = request[key];
        }
        result = await host?.invoke(command, args);
      }
      reply = encodeFrame({ v: PROTOCOL, id, ok: true, result });
    } catch (error) {
      reply = encodeFrame({ v: PROTOCOL, id, ok: false, error: envelope(error) });
    }
    if (stopRequested) {
      // Reply first; draining must not wait on the request that started it.
      socket.end(reply, () => void stop().catch(() => {}));
    } else socket.end(reply);
  }

  const server = createServer((socket) => {
    connections.add(socket);
    socket.on('close', () => connections.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setTimeout(UNAUTHENTICATED_TIMEOUT_MS, () => socket.destroy());
    const decoder = new FrameDecoder();
    let received = false;
    socket.on('data', (chunk: Buffer) => {
      if (received) return;
      let frames: unknown[];
      try {
        frames = decoder.push(chunk);
      } catch {
        socket.destroy();
        return;
      }
      if (frames.length === 0) return;
      received = true;
      socket.setTimeout(0);
      const task = answer(socket, frames[0]).catch(() => {
        socket.destroy();
      });
      inflight.add(task);
      void task.finally(() => inflight.delete(task));
    });
  });

  function stop(): Promise<void> {
    stopping ??= (async () => {
      clearInterval(timer);
      // Closing also unlinks the socket, while the lock is still ours.
      const serverClosed = new Promise<void>((resolve) => server.close(() => resolve()));
      await Promise.allSettled([...inflight]);
      // end() flushes queued replies; the timeout drops a peer that never reads.
      for (const socket of connections) {
        socket.setTimeout(5_000, () => socket.destroy());
        socket.end();
      }
      await serverClosed;
      try {
        await host?.close();
        await writeManifest(root, {
          ...base,
          status: 'stopped',
          port: host?.port ?? savedPort,
          ...(publicOrigin ? { publicOrigin } : {}),
        });
      } finally {
        lock?.release();
      }
    })();
    stopping.then(finish, fail);
    return stopping;
  }

  try {
    await writeManifest(root, { ...base, ...saved, status: 'starting' });
    await removeStaleSocket(path);
    host = await startHost({
      root,
      // Zero means "assign one", which must not move an origin that already served.
      port: options.port || savedPort,
      ...(publicOrigin ? { publicOrigin } : {}),
      ...(options.allowedHosts?.length ? { allowedHosts: options.allowedHosts } : {}),
      ...(options.pickup ? { pickup: options.pickup } : {}),
    });
    await listen(server, path);
    await chmod(path, 0o600);
    await writeManifest(root, {
      ...base,
      status: 'running',
      port: host.port,
      origin: host.origin,
      capability,
      ...(publicOrigin ? { publicOrigin } : {}),
    });
  } catch (error) {
    // A failed start keeps the last good port and origin.
    try {
      if (server.listening) server.close();
      await host?.close();
      await writeManifest(root, { ...base, ...saved, status: 'failed', error: envelope(error) });
    } finally {
      lock.release();
    }
    throw error;
  }

  const running = host;
  const timer =
    idleTimeoutMs > 0
      ? setInterval(
          () => {
            void (async () => {
              if (inflight.size > 0 || !(await running.idle())) {
                idleSince = undefined;
                return;
              }
              idleSince ??= Date.now();
              if (Date.now() - idleSince >= idleTimeoutMs) await stop();
            })().catch(() => {
              // An unreadable idle state is not proof of idleness.
              idleSince = undefined;
            });
          },
          Math.min(60_000, idleTimeoutMs),
        )
      : undefined;

  return { port: running.port, origin: running.origin, closed, stop };
}
