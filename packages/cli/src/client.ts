// Discovers, authenticates, lazily starts and stops the local service.

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { extname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { CliError, fromEnvelope, statusOf, type ErrorEnvelope } from './errors.ts';
import { encodeFrame, FrameDecoder, PROTOCOL, VERSION } from './protocol.ts';
import { acquireLock, checkRoot, prepareRoot, readManifest, socketPath, type Manifest } from './state.ts';

/** Exit status of `server` when another instance already holds the lock. */
export const LOCK_HELD_EXIT = 75;

const REQUEST_TIMEOUT_MS = 120_000;
const LIFECYCLE_TIMEOUT_MS = 15_000;
const STABLE_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function compareSemver(left: string, right: string): number | undefined {
  if (!STABLE_SEMVER.test(left) || !STABLE_SEMVER.test(right)) return undefined;
  const a = left.split('.').map(BigInt);
  const b = right.split('.').map(BigInt);
  for (let i = 0; i < 3; i += 1) {
    if (a[i]! !== b[i]!) return a[i]! < b[i]! ? -1 : 1;
  }
  return 0;
}

export function shouldAutoRestart(
  serviceVersion: string,
  cliVersion = VERSION,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const optOut = env.PROOFSHEET_NO_AUTO_RESTART?.trim().toLowerCase();
  if (optOut === '1' || optOut === 'true') return false;
  return compareSemver(cliVersion, serviceVersion) === 1;
}

export type Settings = { port?: number; publicOrigin?: string; allowedHosts?: string[] };

export type Running = {
  manifest: Manifest;
  info: {
    version: string;
    port: number;
    origin: string;
    publicOrigin?: string;
    pickupConfigured?: boolean;
    pickupDigest?: string | null;
  };
};

export type Call = (command: string, args: Record<string, unknown>) => Promise<unknown>;

export async function exchange(
  root: string,
  manifest: Manifest,
  command: string,
  args: Record<string, unknown>,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<unknown> {
  const { review, epoch, lease, ...rest } = args;
  const id = randomUUID();
  const frame = encodeFrame({
    v: PROTOCOL,
    id,
    command,
    review,
    epoch,
    lease,
    args: rest,
    instance: manifest.instance,
    capability: manifest.capability,
  });
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath(root));
    const decoder = new FrameDecoder();
    let sent = false;
    let settled = false;
    const settle = (error: unknown, result?: unknown) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve(result);
    };
    const lost = () =>
      sent
        ? new CliError(503, 'uncertain', 'No reply; the outcome is unknown. Retry the same command.')
        : new CliError(503, 'unavailable', 'The service is not reachable');
    socket.setTimeout(timeoutMs, () => settle(lost()));
    socket.on('error', () => settle(lost()));
    socket.on('close', () => settle(lost()));
    socket.on('connect', () => {
      sent = true;
      socket.write(frame);
    });
    socket.on('data', (chunk: Buffer) => {
      try {
        const [reply] = decoder.push(chunk) as {
          v: number;
          id: string;
          ok: boolean;
          result?: unknown;
          error?: ErrorEnvelope;
        }[];
        if (!reply) return;
        if (reply.v !== PROTOCOL || reply.id !== id) {
          settle(new CliError(426, 'incompatible_protocol', 'Unexpected IPC reply'));
        } else if (reply.ok) settle(undefined, reply.result);
        else if (reply.error) settle(fromEnvelope(reply.error));
        else settle(lost());
      } catch (error) {
        settle(error);
      }
    });
  });
}

/** Resolves undefined unless a service authenticates as the manifest's instance. */
export async function findService(root: string): Promise<Running | undefined> {
  if (!(await checkRoot(root))) return undefined;
  const manifest = await readManifest(root);
  if (manifest?.status !== 'running') return undefined;
  try {
    const info = (await exchange(root, manifest, 'ping', {}, 5_000)) as Running['info'];
    return { manifest, info };
  } catch (error) {
    // Unreachable, or a manifest read just before a restart replaced it.
    if (statusOf(error) === 503 || statusOf(error) === 403) return undefined;
    throw error;
  }
}

function checkSettings(running: Running, settings: Settings): Running {
  const { port, publicOrigin } = settings;
  if (
    (port !== undefined && port !== 0 && port !== running.info.port) ||
    (publicOrigin !== undefined && (publicOrigin || undefined) !== running.info.publicOrigin)
  ) {
    throw new CliError(
      409,
      'service_settings_differ',
      `The running service uses ${running.info.origin} (port ${running.info.port}). Run stop first.`,
    );
  }
  return running;
}

async function upgradeIdleInstance(root: string, existing: Running): Promise<Running | undefined> {
  const { manifest } = existing;
  let reviews: unknown;
  try {
    reviews = await exchange(root, manifest, 'list', {}, 5_000);
  } catch (error) {
    if (statusOf(error) !== 403 && statusOf(error) !== 503) return existing;
    // A lost reply can also mean another client already stopped this instance.
    const current = await findService(root);
    if (current) return current;
    return waitForReplacement(root, manifest);
  }
  // The host uses waiting and busy for live leases. Only explicit absence is safe.
  if (!Array.isArray(reviews) || !reviews.every((entry) => entry?.listener === 'absent')) {
    return existing;
  }
  try {
    await exchange(root, manifest, 'stop', {}, LIFECYCLE_TIMEOUT_MS);
  } catch (error) {
    if (statusOf(error) !== 403 && statusOf(error) !== 503) throw error;
  }
  return waitForReplacement(root, manifest);
}

async function waitForReplacement(root: string, manifest: Manifest): Promise<Running | undefined> {
  const deadline = Date.now() + LIFECYCLE_TIMEOUT_MS;
  while (await lockHeld(root)) {
    const current = await findService(root);
    if (current && current.manifest.instance !== manifest.instance) return current;
    if (Date.now() >= deadline) {
      throw new CliError(503, 'still_draining', 'The stale service is still draining. Nothing was killed.');
    }
    await delay(50);
  }
  return undefined;
}

export async function ensureService(
  root: string,
  settings: Settings,
  env: NodeJS.ProcessEnv,
): Promise<Running> {
  await prepareRoot(root);
  socketPath(root);
  const existing = await findService(root);
  if (existing) {
    checkSettings(existing, settings);
    if (!shouldAutoRestart(existing.info.version, VERSION, env)) return existing;
    const current = await upgradeIdleInstance(root, existing);
    if (current) return checkSettings(current, settings);
  }

  const self = fileURLToPath(import.meta.url);
  const entry = fileURLToPath(new URL(`./index${extname(self)}`, import.meta.url));
  const port = settings.port === undefined ? [] : ['--port', String(settings.port)];
  const child = spawn(process.execPath, [entry, 'server', ...port], {
    cwd: root,
    env: { ...env, PROOFSHEET_HOME: root },
    detached: true,
    stdio: 'ignore',
  });
  let exit: number | undefined;
  child.once('error', () => (exit = -1));
  child.once('exit', (code) => (exit = code ?? -1));
  child.unref();

  const deadline = Date.now() + LIFECYCLE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const running = await findService(root);
    if (running) return checkSettings(running, settings);
    if (exit !== undefined && exit !== LOCK_HELD_EXIT) {
      const manifest = await readManifest(root);
      if (manifest?.status === 'failed' && manifest.pid === child.pid && manifest.error) {
        throw fromEnvelope(manifest.error);
      }
      throw new CliError(503, 'start_failed', 'Service exited. Run `server` to see the failure.');
    }
    await delay(50);
  }
  throw new CliError(503, 'start_timeout', 'Service did not become ready. Nothing was killed.');
}

async function lockHeld(root: string): Promise<boolean> {
  const lock = await acquireLock(root, 0);
  lock?.release();
  return !lock;
}

/** Why a command that does not start the service cannot reach it. */
export async function unreachable(root: string): Promise<CliError> {
  return (await checkRoot(root)) && (await lockHeld(root))
    ? new CliError(503, 'unavailable', 'A service holds the lock but does not answer')
    : new CliError(503, 'service_stopped', 'The service is stopped. Run resume --review ID first.');
}

/** Stops only the authenticated instance, and waits until it releases the lock. */
export async function stopService(root: string): Promise<{ stopped: boolean }> {
  const running = await findService(root);
  if (!running) {
    if ((await checkRoot(root)) && (await lockHeld(root))) throw await unreachable(root);
    return { stopped: false };
  }
  await exchange(root, running.manifest, 'stop', {});
  const deadline = Date.now() + LIFECYCLE_TIMEOUT_MS;
  while (await lockHeld(root)) {
    if (Date.now() >= deadline) {
      throw new CliError(503, 'still_draining', 'The service is still draining. Nothing was killed.');
    }
    await delay(50);
  }
  return { stopped: true };
}
