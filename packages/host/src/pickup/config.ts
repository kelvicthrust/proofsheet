// Host-local T4 pickup configuration loader and local CLI harness caller detection.
// Pickup stays disabled by default unless explicitly configured in PROOFSHEET_HOME/pickup.json
// (or explicit PROOFSHEET_PICKUP_* env vars). Supports built-in Orca, Paseo, terminal
// mailbox/next-turn adapters, and arbitrary custom harness adapters for future clients
// (Claude Desktop, ChatGPT Desktop, t3code, IDE bridges, etc.).
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { canonical, fail, parseStrict } from '../../../contracts/src/index.ts';
import type { Caller } from '../pickup.ts';
import { checkBinary, type CustomHarnessRoute, type PickupConfig, type RouteBinary } from './exec.ts';
import { isToken } from './providers.ts';

const ENV_VAR_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const HARNESS_ID_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;

export function defaultHostId(): string {
  const clean = hostname()
    .replace(/[^A-Za-z0-9._:-]+/g, '-')
    .replace(/^-+/, '');
  return isToken(clean) ? clean : 'local';
}

export function pickupConfigPath(root: string, env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.PROOFSHEET_PICKUP_CONFIG?.trim();
  return explicit || join(root, 'pickup.json');
}

function parseRoute(value: unknown, name: string): RouteBinary {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(422, 'pickup_config', `Expected an object for pickup route ${name}.`);
  }
  const rec = value as Record<string, unknown>;
  if (typeof rec.bin !== 'string' || !rec.bin.trim()) {
    fail(422, 'pickup_config', `Pickup route ${name} requires an absolute binary path.`);
  }
  try {
    checkBinary(rec.bin);
  } catch (error) {
    fail(422, 'pickup_config', `Pickup route ${name}: ${(error as Error).message}`);
  }
  let argsPrefix: string[] | undefined;
  if (rec.argsPrefix !== undefined) {
    if (!Array.isArray(rec.argsPrefix) || !rec.argsPrefix.every((a) => typeof a === 'string')) {
      fail(422, 'pickup_config', `Pickup route ${name}.argsPrefix must be a string array.`);
    }
    argsPrefix = [...rec.argsPrefix];
  }
  return { bin: rec.bin, ...(argsPrefix ? { argsPrefix } : {}) };
}

function parseCustom(value: unknown): Record<string, CustomHarnessRoute> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(422, 'pickup_config', 'Pickup custom adapters must be a JSON object.');
  }
  const result: Record<string, CustomHarnessRoute> = {};
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!HARNESS_ID_RE.test(id)) {
      fail(422, 'pickup_config', `Custom pickup adapter ID "${id}" must match ${HARNESS_ID_RE}.`);
    }
    const route = parseRoute(raw, `custom.${id}`);
    const rec = raw as Record<string, unknown>;
    if (typeof rec.envVar !== 'string' || !ENV_VAR_RE.test(rec.envVar)) {
      fail(422, 'pickup_config', `Custom pickup adapter "${id}" requires an uppercase envVar name.`);
    }
    if (typeof rec.label !== 'string' || !rec.label.trim() || [...rec.label].length > 64) {
      fail(422, 'pickup_config', `Custom pickup adapter "${id}" requires a non-empty label.`);
    }
    result[id] = { ...route, envVar: rec.envVar, label: rec.label.trim() };
  }
  return result;
}

export function readPickupFile(path: string): Record<string, unknown> | undefined {
  const before = lstatSync(path, { throwIfNoEntry: false });
  if (!before) return undefined;
  if (!before.isFile()) fail(422, 'pickup_config', 'Expected a regular pickup file.');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (
      !st.isFile() ||
      st.nlink !== 1 ||
      (st.mode & 0o7777) !== 0o600 ||
      (process.getuid && st.uid !== process.getuid())
    ) {
      fail(422, 'pickup_config', `Expected an owner-only 0600 pickup file with one link: ${path}`);
    }
    const parsed = parseStrict(readFileSync(fd, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      fail(422, 'pickup_config', 'Pickup config must be a JSON object.');
    }
    return parsed as Record<string, unknown>;
  } finally {
    closeSync(fd);
  }
}

export function pickupConfigDigest(config: PickupConfig | undefined): string | null {
  if (!config) return null;
  return createHash('sha256').update(canonical(config)).digest('hex');
}

export function loadPickupConfig(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
): PickupConfig | undefined {
  if (env.PROOFSHEET_PICKUP?.trim().toLowerCase() === 'off') return undefined;
  const path = pickupConfigPath(root, env);
  let config: PickupConfig | undefined;
  const rec = readPickupFile(path);
  if (rec) {
    if (rec.v !== 1) fail(422, 'pickup_config', 'Pickup config requires v: 1.');
    const hostId = typeof rec.hostId === 'string' && rec.hostId.trim() ? rec.hostId.trim() : defaultHostId();
    if (!isToken(hostId)) fail(422, 'pickup_config', 'Pickup config hostId must be a safe token.');
    let deadlineMs: number | undefined;
    if (rec.deadlineMs !== undefined) {
      if (
        typeof rec.deadlineMs !== 'number' ||
        !Number.isInteger(rec.deadlineMs) ||
        rec.deadlineMs < 1000 ||
        rec.deadlineMs > 60000
      ) {
        fail(422, 'pickup_config', 'Pickup config deadlineMs must be an integer between 1000 and 60000.');
      }
      deadlineMs = rec.deadlineMs;
    }
    config = {
      hostId,
      ...(deadlineMs !== undefined ? { deadlineMs } : {}),
      ...(rec.orca !== undefined ? { orca: parseRoute(rec.orca, 'orca') } : {}),
      ...(rec.orcaTerminal !== undefined
        ? { orcaTerminal: parseRoute(rec.orcaTerminal, 'orcaTerminal') }
        : {}),
      ...(rec.paseo !== undefined ? { paseo: parseRoute(rec.paseo, 'paseo') } : {}),
      ...(rec.mailbox !== undefined ? { mailbox: parseRoute(rec.mailbox, 'mailbox') } : {}),
      ...(rec.nextTurn !== undefined ? { nextTurn: parseRoute(rec.nextTurn, 'nextTurn') } : {}),
      ...(rec.custom !== undefined ? { custom: parseCustom(rec.custom) } : {}),
    };
  } else if (env.PROOFSHEET_PICKUP_CONFIG?.trim()) {
    fail(422, 'pickup_config', `Configured PROOFSHEET_PICKUP_CONFIG does not exist: ${path}`);
  }

  const orcaBin = env.PROOFSHEET_PICKUP_ORCA_BIN?.trim();
  if (orcaBin) {
    const route = parseRoute({ bin: orcaBin }, 'PROOFSHEET_PICKUP_ORCA_BIN');
    const hostId = env.PROOFSHEET_PICKUP_HOST_ID?.trim() || config?.hostId || defaultHostId();
    if (!isToken(hostId)) fail(422, 'pickup_config', 'PROOFSHEET_PICKUP_HOST_ID must be a safe token.');
    config = { ...(config ?? { hostId }), hostId, orca: route };
  }

  if (!config) return undefined;
  const hasRoute =
    Boolean(config.orca || config.orcaTerminal || config.paseo || config.mailbox || config.nextTurn) ||
    Boolean(config.custom && Object.keys(config.custom).length > 0);
  return hasRoute ? config : undefined;
}

function verifiedDir(path: string | undefined): string | undefined {
  if (!path?.trim()) return undefined;
  try {
    const st = lstatSync(path);
    if (!st.isDirectory()) return undefined;
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return undefined;
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

export function detectCallerFromEnv(
  env: NodeJS.ProcessEnv,
  config: PickupConfig | undefined,
  cwd: string,
): Caller {
  if (env.PROOFSHEET_PICKUP?.trim().toLowerCase() === 'off') return {};
  const caller: Caller = {};
  const orcaChat = env.ORCA_AGENT_SESSION_ID?.trim();
  if (orcaChat) caller.orca = { conversationId: orcaChat };
  const paseo = env.PASEO_CONVERSATION_ID?.trim();
  if (paseo) caller.paseo = { conversationId: paseo };
  const orcaTerm = env.ORCA_TERMINAL_HANDLE?.trim();
  const termConv = env.PROOFSHEET_TERMINAL_CONVERSATION_ID?.trim();
  const termCap = env.PROOFSHEET_TERMINAL_CAPABILITY?.trim();
  if (orcaTerm && !termConv) {
    caller.terminal = { conversationId: orcaTerm };
  } else if (termConv) {
    caller.terminal = { conversationId: termConv, ...(termCap ? { capability: termCap } : {}) };
  }
  if (config?.custom) {
    const matches: { id: string; conversationId: string }[] = [];
    for (const [id, route] of Object.entries(config.custom)) {
      const val = env[route.envVar]?.trim();
      if (val) matches.push({ id, conversationId: val });
    }
    if (matches.length > 0) caller.custom = matches;
  }
  const physicalCwd = verifiedDir(cwd);
  if (physicalCwd) caller.workspace = physicalCwd;
  const scratch = verifiedDir(env.ORCA_CHAT_SCRATCH_DIR) ?? verifiedDir(env.PROOFSHEET_SCRATCH_DIR);
  if (scratch) caller.scratchDir = scratch;
  // Antigravity keeps an Orca chat's files beside its scratch folder, under the same name.
  const orcaScratch = orcaChat && verifiedDir(env.ORCA_CHAT_SCRATCH_DIR);
  if (orcaScratch) {
    const agentDir = verifiedDir(
      join(dirname(dirname(orcaScratch)), 'agy-sessions', basename(orcaScratch), 'brain'),
    );
    if (agentDir) caller.agentDir = agentDir;
  }
  return caller;
}

export function hasCallerClaim(caller: Caller): boolean {
  return Boolean(
    caller.orca || caller.paseo || caller.terminal || (caller.custom && caller.custom.length > 0),
  );
}
