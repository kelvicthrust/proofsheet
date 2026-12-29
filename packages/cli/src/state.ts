// Owner-only files under the state root: service manifest, lifetime lock,
// listener handles and the ledger of operations whose outcome is unknown.

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, link, lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canonical } from '../../contracts/src/index.ts';
import { CliError, type ErrorEnvelope } from './errors.ts';

export type Manifest = {
  v: 1;
  status: 'starting' | 'running' | 'stopped' | 'failed';
  instance: string;
  pid: number;
  /** Last port that served successfully. Zero until the first successful start. */
  port: number;
  publicOrigin?: string;
  origin?: string;
  capability?: string;
  startedAt: string;
  error?: ErrorEnvelope;
};

export function stateRoot(env: NodeJS.ProcessEnv, cwd: string): string {
  return env.PROOFSHEET_HOME ? resolve(cwd, env.PROOFSHEET_HOME) : join(env.HOME || homedir(), '.proofsheet');
}

/** Returns false when the root does not exist and throws when it is not private. */
export async function checkRoot(root: string): Promise<boolean> {
  let stats;
  try {
    stats = await lstat(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  if (!stats.isDirectory() || stats.uid !== process.getuid?.() || (stats.mode & 0o077) !== 0) {
    throw new CliError(
      403,
      'insecure_state_root',
      `State root must be a directory you own with mode 0700 (not a symlink): ${root}`,
    );
  }
  return true;
}

export async function prepareRoot(root: string): Promise<void> {
  const created = await mkdir(root, { recursive: true, mode: 0o700 });
  if (created !== undefined) await chmod(root, 0o700);
  await checkRoot(root);
}

export function socketPath(root: string): string {
  const path = join(root, 'service.sock');
  // sockaddr_un holds 104 bytes on macOS, including the terminator.
  if (Buffer.byteLength(path) > 103) {
    throw new CliError(400, 'state_root_too_long', 'PROOFSHEET_HOME is too long for a Unix socket');
  }
  return path;
}

async function readPrivate(path: string): Promise<string | undefined> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.uid !== process.getuid?.() || (stats.mode & 0o077) !== 0) {
      throw new CliError(403, 'insecure_state_file', `State file is not owner-only: ${path}`);
    }
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

async function writeTemporary(path: string, value: unknown): Promise<string> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(value));
    await handle.sync();
  } finally {
    await handle.close();
  }
  return temporary;
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function replacePrivate(path: string, value: unknown): Promise<void> {
  await rename(await writeTemporary(path, value), path);
  await syncDirectory(dirname(path));
}

async function readJson<T>(path: string): Promise<T | undefined> {
  const text = await readPrivate(path);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new CliError(500, 'corrupt_state', `State file is unreadable; inspect it: ${path}`);
  }
}

export async function readManifest(root: string): Promise<Manifest | undefined> {
  const manifest = await readJson<Manifest>(join(root, 'service.json'));
  if (manifest && manifest.v !== 1) {
    throw new CliError(426, 'incompatible_protocol', 'Service manifest has an unknown version');
  }
  return manifest;
}

export function writeManifest(root: string, manifest: Manifest): Promise<void> {
  return replacePrivate(join(root, 'service.json'), manifest);
}

/**
 * Takes the OS-backed service lock. SQLite holds it until release or process
 * death, so a killed service never leaves a stale lock behind.
 */
export async function acquireLock(
  root: string,
  busyMs: number,
): Promise<{ release: () => void } | undefined> {
  const path = join(root, 'service.lock.sqlite');
  const guard = await open(path, constants.O_CREAT | constants.O_NOFOLLOW | constants.O_RDWR, 0o600);
  try {
    const stat = await guard.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.())
      throw new CliError(403, 'lock', 'Unsafe service lock');
  } finally {
    await guard.close();
  }
  const database = new DatabaseSync(path);
  try {
    database.exec(`PRAGMA busy_timeout = ${Math.trunc(busyMs)}`);
    database.exec('BEGIN EXCLUSIVE');
    await chmod(path, 0o600);
  } catch (error) {
    database.close();
    const code = (error as { errcode?: number }).errcode;
    if (code !== undefined && ((code & 0xff) === 5 || (code & 0xff) === 6)) return undefined;
    throw error;
  }
  return {
    release: () => {
      database.exec('ROLLBACK');
      database.close();
    },
  };
}

export type Handle = { review: string; lease: string; owner: string };

const HANDLE_ID = /^h[A-Za-z0-9_-]{24}$/;

function handlePath(root: string, id: string): string {
  if (!HANDLE_ID.test(id)) throw new CliError(400, 'usage', 'Malformed listener handle');
  return join(root, 'handles', `${id}.json`);
}

async function entries(directory: string): Promise<string[]> {
  try {
    return (await readdir(directory)).filter((name) => name.endsWith('.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** A new claim fences every earlier lease of the review, so their handles go. */
export async function saveHandle(root: string, handle: Handle): Promise<string> {
  const directory = join(root, 'handles');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const name of await entries(directory)) {
    const previous = await readJson<Handle>(join(directory, name));
    if (previous?.review === handle.review) await rm(join(directory, name), { force: true });
  }
  const id = `h${randomBytes(18).toString('base64url')}`;
  await replacePrivate(handlePath(root, id), handle);
  return id;
}

export async function loadHandle(root: string, id: string): Promise<Handle> {
  const handle = await readJson<Handle>(handlePath(root, id));
  if (!handle) {
    throw new CliError(
      409,
      'lease_lost',
      'This listener handle is released or replaced. Run resume --claim to reconcile.',
    );
  }
  return handle;
}

export function removeHandle(root: string, id: string): Promise<void> {
  return rm(handlePath(root, id), { force: true });
}

export type PendingOperation = { operationId: string; command: string; review: string; at: string };

/**
 * Persists an operation ID before the request leaves, keyed by its content, so
 * running the same command after a lost response replays the same operation.
 */
export async function beginOperation(
  root: string,
  command: string,
  review: string,
  input: unknown,
): Promise<{ operationId: string; reused: boolean; clear: () => Promise<void> }> {
  const directory = join(root, 'pending');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const fingerprint = createHash('sha256').update(canonical({ command, review, input })).digest('hex');
  const path = join(directory, `${fingerprint}.json`);
  const record: PendingOperation = {
    operationId: randomUUID(),
    command,
    review,
    at: new Date().toISOString(),
  };
  const temporary = await writeTemporary(path, record);
  let reused = false;
  try {
    await link(temporary, path);
    await syncDirectory(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    reused = true;
  } finally {
    await rm(temporary, { force: true });
  }
  const stored = reused ? await readJson<PendingOperation>(path) : record;
  if (!stored) throw new CliError(409, 'operation_busy', 'Operation changed; run the command again');
  return {
    operationId: stored.operationId,
    reused,
    clear: () => rm(path, { force: true }),
  };
}

export async function pendingOperations(root: string, review: string): Promise<PendingOperation[]> {
  const directory = join(root, 'pending');
  const found: PendingOperation[] = [];
  for (const name of await entries(directory)) {
    const record = await readJson<PendingOperation>(join(directory, name));
    if (record?.review === review) found.push(record);
  }
  return found;
}
