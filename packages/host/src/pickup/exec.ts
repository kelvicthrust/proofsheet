// Bounded local-executable transport for T4 confirmed pickup.
// Disabled unless explicitly configured with a hostId and verified local binary.
// Never uses a shell, never injects terminal keystrokes, and on abort stops and
// awaits only its own child process.
import { spawn } from 'node:child_process';
import { accessSync, constants, lstatSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { isToken } from './providers.ts';
import type { Adapters, InspectRequest, Route, SendRequest, Transport } from './providers.ts';

export type RouteBinary = {
  bin: string;
  argsPrefix?: string[];
};

export type CustomHarnessRoute = RouteBinary & {
  label: string;
  envVar: string;
};

export type PickupConfig = {
  hostId: string;
  deadlineMs?: number;
  orca?: RouteBinary;
  orcaTerminal?: RouteBinary;
  paseo?: RouteBinary;
  mailbox?: RouteBinary;
  nextTurn?: RouteBinary;
  custom?: Record<string, CustomHarnessRoute>;
};

const MAX_STDOUT = 256 * 1024;
const KILL_GRACE_MS = 500;
const ALLOWED_ENV = /^(PATH|HOME|USER|LANG|LC_ALL|LC_CTYPE|TMPDIR|TZ)$/;

function safeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && ALLOWED_ENV.test(key)) env[key] = value;
  }
  return env;
}

export function checkBinary(bin: string): void {
  if (!isAbsolute(bin)) throw new Error('Pickup binary must be an absolute path.');
  const info = lstatSync(bin);
  if (!info.isFile() || (info.mode & 0o022) !== 0)
    throw new Error('Pickup binary must be a non-writable regular file.');
  accessSync(bin, constants.X_OK);
}

function argvForInspect(request: InspectRequest): string[] {
  switch (request.provider) {
    case 'orca':
      return ['agent', 'show', '--id', request.conversationId, '--json'];
    case 'orcaTerminal':
      return ['terminal', 'list', '--json'];
    case 'paseo':
      return [...request.argv];
    case 'terminal':
      return [
        request.operation === 'mailbox.inspect' ? 'mailbox' : 'conversation',
        'inspect',
        request.conversationId,
        '--json',
      ];
    case 'custom':
      return ['inspect', request.conversationId, '--json'];
  }
}

function argvForSend(request: SendRequest): string[] {
  switch (request.provider) {
    case 'orca':
      // Orca `agent send` queues behind a running turn by default (never pass `--now`).
      return ['agent', 'send', '--id', request.conversationId, '--text', request.message, '--json'];
    case 'orcaTerminal':
      // Verified Orca terminal mailbox — never injects raw PTY keystrokes (`terminal send`).
      return [
        'orchestration',
        'send',
        '--to',
        request.recipient,
        '--type',
        'question',
        '--subject',
        'Proofsheet feedback ready',
        '--body',
        request.message,
        '--json',
      ];
    case 'paseo':
      return [...request.argv];
    case 'terminal':
      return ['mailbox', 'send', request.recipient, '--json', request.message];
    case 'custom':
      return ['send', request.conversationId, '--json', request.message];
  }
}

function stripOrcaPrefix(id: string): string {
  return id.startsWith('orca_session_id:') ? id.slice('orca_session_id:'.length) : id;
}

/**
 * Normalizes real Orca CLI (`orca agent show --json`) envelopes into the
 * provider-neutral Observation shape expected by `observed()`, while passing
 * already-normalized observations through unchanged.
 */
export function normalizeOrcaInspect(request: InspectRequest, raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null) return raw;
  const envelope = raw as Record<string, unknown>;
  if (!('ok' in envelope)) return raw;
  if (envelope.ok !== true || typeof envelope.result !== 'object' || envelope.result === null) return null;
  const result = envelope.result as Record<string, unknown>;
  const meta =
    typeof envelope._meta === 'object' && envelope._meta !== null
      ? (envelope._meta as Record<string, unknown>)
      : {};
  const runtimeId = typeof meta.runtimeId === 'string' ? meta.runtimeId : '';
  const places = Array.isArray(result.places) ? result.places : [];
  const expectedBare = stripOrcaPrefix(request.conversationId);
  // Send addresses the session alone. Filtering away competing places would hide ambiguity.
  if (
    !isToken(expectedBare) ||
    !isToken(runtimeId) ||
    ('kind' in result && result.kind !== 'chat') ||
    ('hostId' in result && result.hostId !== 'local') ||
    ('orcaSessionId' in result &&
      (typeof result.orcaSessionId !== 'string' || stripOrcaPrefix(result.orcaSessionId) !== expectedBare)) ||
    places.length !== 1
  )
    return null;
  const place = places[0] as Record<string, unknown> | null;
  if (
    place?.hostId !== 'local' ||
    place.kind !== 'chat' ||
    typeof place.orcaSessionId !== 'string' ||
    stripOrcaPrefix(place.orcaSessionId) !== expectedBare
  )
    return null;
  const worktreeId = typeof place.worktreeId === 'string' ? place.worktreeId : '';
  const sep = worktreeId.indexOf('::');
  const workspaceId = sep >= 0 ? worktreeId.slice(sep + 2) : '';
  const generation = typeof place.paneKey === 'string' ? place.paneKey : '';
  if (sep < 1 || !isAbsolute(workspaceId) || !isToken(generation)) return null;
  const rawTitle = typeof place.title === 'string' ? place.title : 'Orca chat';
  if (rawTitle.includes(expectedBare)) return null;
  const label = [...rawTitle.replace(/\p{Cc}/gu, ' ').trim()].slice(0, 96).join('') || 'Orca chat';
  return {
    hostId: request.hostId,
    workspaceId,
    providerInstance: runtimeId,
    conversationId: request.conversationId,
    generation,
    label,
    state: 'active',
    chat: 'structured',
    exactRecipient: true,
  };
}

/**
 * Normalizes real Orca CLI (`orca agent send --json`) envelopes into
 * `{ outcome: 'admitted' | 'refused', requestId? }`, passing normalized
 * fixtures through unchanged.
 */
export function normalizeOrcaSend(raw: unknown, expectedConversationId?: string): unknown {
  if (typeof raw !== 'object' || raw === null) return raw;
  const rec = raw as Record<string, unknown>;
  if (!('ok' in rec)) return raw;
  // The envelope ID correlates the CLI call. Only the provider request ID can be tracked.
  const result = rec.result as Record<string, unknown> | null;
  if (rec.ok === true && !rec.error) {
    // Only legacy replies without a receipt can prove admission with a flat ID.
    if (
      isToken(result?.requestId) &&
      result.receipt === undefined &&
      (result.status === undefined || result.status === 'accepted')
    )
      return { outcome: 'admitted', requestId: result.requestId };
    const receipt =
      typeof result?.receipt === 'object' && result.receipt !== null
        ? (result.receipt as Record<string, unknown>)
        : null;
    const deliveryOk =
      typeof receipt?.delivery === 'string' &&
      (receipt.delivery === 'admitted' || receipt.delivery.startsWith('admitted_'));
    const sessionOk =
      !expectedConversationId ||
      (typeof receipt?.orcaSessionId === 'string' &&
        stripOrcaPrefix(receipt.orcaSessionId) === stripOrcaPrefix(expectedConversationId));
    if (
      result?.status === 'accepted' &&
      receipt?.kind === 'chat' &&
      deliveryOk &&
      sessionOk &&
      isToken(receipt.requestId)
    )
      return { outcome: 'admitted', requestId: receipt.requestId };
  }
  const error = rec.error as Record<string, unknown> | null;
  if (rec.ok === false && error?.code === 'refused' && !rec.result) return { outcome: 'refused' };
  return null;
}

async function runBinary(
  route: RouteBinary,
  argv: string[],
  signal: AbortSignal,
  input?: InspectRequest | SendRequest,
): Promise<unknown> {
  checkBinary(route.bin);
  if (signal.aborted) throw new Error('Pickup request aborted before launch.');
  const fullArgs = [...(route.argsPrefix ?? []), ...argv];
  return new Promise((resolve, reject) => {
    const child = spawn(route.bin, fullArgs, {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: safeEnv(),
    });
    let inputError: Error | undefined;
    child.stdin.on('error', (error) => {
      inputError = error;
    });
    child.stdin.end(input ? JSON.stringify(input) + '\n' : undefined);
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (err: unknown, value?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(value);
    };

    const onAbort = () => {
      if (killTimer) return;
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        killTimer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }, KILL_GRACE_MS);
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_STDOUT) {
        onAbort();
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.resume();
    child.once('error', (error) => finish(error));
    child.once('close', (code) => {
      if (inputError) return finish(inputError);
      if (signal.aborted) return finish(new Error('Pickup process timed out and exited.'));
      if (total > MAX_STDOUT) return finish(new Error('Pickup output exceeded limit.'));
      if (code !== 0) return finish(new Error(`Pickup process exited with status ${code}.`));
      try {
        finish(null, JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        finish(new Error('Pickup process returned invalid JSON.'));
      }
    });
  });
}

/**
 * Normalizes real Orca CLI (`orca terminal list --json`) envelopes into the
 * Observation shape expected by `observed()` for an exact terminal handle.
 */
export function normalizeOrcaTerminalInspect(request: InspectRequest, raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null) return raw;
  const envelope = raw as Record<string, unknown>;
  if (!('ok' in envelope)) return raw;
  if (envelope.ok !== true || typeof envelope.result !== 'object' || envelope.result === null) return null;
  const result = envelope.result as Record<string, unknown>;
  const meta =
    typeof envelope._meta === 'object' && envelope._meta !== null
      ? (envelope._meta as Record<string, unknown>)
      : {};
  const runtimeId = typeof meta.runtimeId === 'string' ? meta.runtimeId : '';
  const terminals = Array.isArray(result.terminals) ? result.terminals : [];
  if (!isToken(runtimeId)) return null;
  const matches = terminals.filter(
    (entry): entry is Record<string, unknown> =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as Record<string, unknown>).handle === request.conversationId,
  );
  if (matches.length !== 1) return null;
  const term = matches[0]!;
  if (
    term.executionHostId !== 'local' ||
    term.verdict !== 'live' ||
    term.orphaned === true ||
    term.connected !== true
  )
    return null;
  const workspaceId = typeof term.worktreePath === 'string' ? term.worktreePath : '';
  const generation = typeof term.incarnationId === 'string' ? term.incarnationId : '';
  if (!isAbsolute(workspaceId) || !isToken(generation)) return null;
  const rawTitle = typeof term.title === 'string' ? term.title : 'Orca terminal';
  if (rawTitle.includes(request.conversationId)) return null;
  const label = [...rawTitle.replace(/\p{Cc}/gu, ' ').trim()].slice(0, 96).join('') || 'Orca terminal';
  return {
    hostId: request.hostId,
    workspaceId,
    providerInstance: runtimeId,
    conversationId: request.conversationId,
    generation,
    label,
    state: 'active',
    chat: 'terminal',
    exactRecipient: true,
    mailbox: request.conversationId,
  };
}

/**
 * Normalizes real Orca CLI (`orca orchestration send --json`) envelopes into
 * `{ outcome: 'admitted' | 'refused', requestId? }`, passing normalized
 * fixtures through unchanged.
 */
export function normalizeOrcaTerminalSend(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null) return raw;
  const rec = raw as Record<string, unknown>;
  if (!('ok' in rec)) return raw;
  const result = rec.result as Record<string, unknown> | null;
  const message =
    typeof result?.message === 'object' && result.message !== null
      ? (result.message as Record<string, unknown>)
      : null;
  const receipt =
    typeof result?.receipt === 'object' && result.receipt !== null
      ? (result.receipt as Record<string, unknown>)
      : null;
  const id = isToken(result?.messageId)
    ? result.messageId
    : isToken(result?.requestId)
      ? result.requestId
      : isToken(result?.id)
        ? result.id
        : isToken(message?.id)
          ? message.id
          : isToken(receipt?.requestId)
            ? receipt.requestId
            : undefined;
  if (rec.ok === true && !rec.error && id) return { outcome: 'admitted', requestId: id };
  const error = rec.error as Record<string, unknown> | null;
  if (rec.ok === false && error?.code === 'refused' && !rec.result) return { outcome: 'refused' };
  return null;
}

function transportFor(route: RouteBinary): Transport {
  return {
    inspect: async (request, signal) => {
      const raw = await runBinary(
        route,
        argvForInspect(request),
        signal,
        request.provider === 'custom' ? request : undefined,
      );
      if (request.provider === 'orca') return normalizeOrcaInspect(request, raw);
      if (request.provider === 'orcaTerminal') return normalizeOrcaTerminalInspect(request, raw);
      return raw;
    },
    send: async (request, signal) => {
      const raw = await runBinary(
        route,
        argvForSend(request),
        signal,
        request.provider === 'custom' ? request : undefined,
      );
      if (request.provider === 'orca') return normalizeOrcaSend(raw, request.conversationId);
      if (request.provider === 'orcaTerminal') return normalizeOrcaTerminalSend(raw);
      return raw;
    },
  };
}

export function createAdapters(config?: PickupConfig): Adapters {
  if (!config?.hostId) return {};
  const adapters: Adapters = {
    hostId: config.hostId,
    ...(config.deadlineMs !== undefined ? { deadlineMs: config.deadlineMs } : {}),
  };
  for (const name of ['orca', 'orcaTerminal', 'paseo', 'mailbox', 'nextTurn'] as Route[]) {
    const route = config[name];
    if (!route) continue;
    if (name === 'nextTurn') adapters.nextTurn = { inspect: transportFor(route).inspect };
    else adapters[name] = transportFor(route);
  }
  // Configuring Orca enables both Orca Chat (`agent send`) and Orca Terminal (`orchestration send`).
  if (config.orca && !adapters.orcaTerminal) adapters.orcaTerminal = transportFor(config.orca);
  if (config.custom) {
    adapters.custom = {};
    for (const [id, route] of Object.entries(config.custom)) {
      adapters.custom[id] = {
        label: route.label,
        envVar: route.envVar,
        transport: transportFor(route),
      };
    }
  }
  return adapters;
}
