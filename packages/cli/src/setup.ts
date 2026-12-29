// F8.04 & F8.05: Optional hooks and plugin setup with explicit target, preview,
// confirmation hash, and undo. Never modifies real global configurations unless
// explicitly targeted and confirmed.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync, renameSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { canonical, fail } from '../../contracts/src/index.ts';
import {
  defaultHostId,
  detectCallerFromEnv,
  loadPickupConfig,
  pickupConfigDigest,
  pickupConfigPath,
  readPickupFile,
} from '../../host/src/pickup/config.ts';
import { checkBinary } from '../../host/src/pickup/exec.ts';
import { isToken } from '../../host/src/pickup/providers.ts';
import { findService } from './client.ts';
import { usage } from './errors.ts';

export type SetupKind = 'hooks' | 'plugin';
export type Harness = 'claude' | 'codex' | 'opencode' | 'copilot' | 'vscode' | 'cursor';
export type PickupHarness = 'orca' | 'paseo' | 'mailbox' | 'nextTurn' | 'custom';

const HOOK_MARKER = 'proofsheet-session-hook-v1';

function digest(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

function readJsonOrEmpty(path: string): Record<string, unknown> {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return {};
  if (!st.isFile() || st.nlink !== 1) fail(422, 'config', 'Expected an unlinked regular file.');
  const text = readFileSync(path, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // SyntaxError messages can include excerpts of unrelated private settings.
    fail(422, 'config', 'Expected valid JSON in the selected settings file.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    fail(422, 'config', `Expected a JSON object in ${path}.`);
  return parsed as Record<string, unknown>;
}

function targetFile(kind: SetupKind, harness: Harness, targetDir: string): string {
  const dir = resolve(targetDir);
  if (kind === 'hooks') {
    switch (harness) {
      case 'claude':
        return join(dir, 'claude-settings.json');
      case 'codex':
        return join(dir, 'codex-hooks.json');
      case 'opencode':
        return join(dir, 'opencode-hooks.json');
      case 'copilot':
        return join(dir, 'copilot-hooks.json');
      default:
        fail(422, 'harness', `Hooks setup supports claude, codex, opencode or copilot (not ${harness}).`);
    }
  }
  switch (harness) {
    case 'vscode':
      return join(dir, 'vscode-settings.json');
    case 'cursor':
      return join(dir, 'cursor-plugins.json');
    case 'copilot':
      return join(dir, 'copilot-plugins.json');
    default:
      fail(422, 'harness', `Plugin setup supports vscode, cursor or copilot (not ${harness}).`);
  }
}

function computeNext(
  kind: SetupKind,
  harness: Harness,
  current: Record<string, unknown>,
  command: string,
  undo: boolean,
): Record<string, unknown> {
  const next = structuredClone(current);
  if (kind === 'hooks') {
    if (
      next.hooks !== undefined &&
      (!next.hooks || typeof next.hooks !== 'object' || Array.isArray(next.hooks))
    )
      fail(422, 'config', 'Expected hooks object.');
    const hooks =
      next.hooks && typeof next.hooks === 'object' && !Array.isArray(next.hooks)
        ? ({ ...(next.hooks as Record<string, unknown>) } as Record<string, unknown>)
        : {};
    if (hooks.SessionStart !== undefined && !Array.isArray(hooks.SessionStart))
      fail(422, 'config', 'Expected SessionStart array.');
    const existing = Array.isArray(hooks.SessionStart) ? [...hooks.SessionStart] : [];
    const filtered = existing.filter((entry) => {
      if (!entry || typeof entry !== 'object') return true;
      return (entry as Record<string, unknown>).id !== HOOK_MARKER;
    });
    if (!undo) {
      filtered.push({
        id: HOOK_MARKER,
        harness,
        command: `${command} list --json`,
        description: 'List active local Proofsheet reviews at session start.',
      });
    }
    hooks.SessionStart = filtered;
    next.hooks = hooks;
    return next;
  }

  if (
    next.proofsheetPlugins !== undefined &&
    (!next.proofsheetPlugins ||
      typeof next.proofsheetPlugins !== 'object' ||
      Array.isArray(next.proofsheetPlugins))
  )
    fail(422, 'config', 'Expected plugin object.');
  const plugins =
    next.proofsheetPlugins &&
    typeof next.proofsheetPlugins === 'object' &&
    !Array.isArray(next.proofsheetPlugins)
      ? ({ ...(next.proofsheetPlugins as Record<string, unknown>) } as Record<string, unknown>)
      : {};
  if (undo) delete plugins[harness];
  else plugins[harness] = { command, mcpServer: false, registered: true };
  next.proofsheetPlugins = plugins;
  return next;
}

export function runSetup(options: {
  kind: SetupKind;
  harness: Harness;
  targetDir: string;
  command?: string;
  undo?: boolean;
  confirm?: string;
}) {
  const command = options.command ?? 'proofsheet';
  const dir = resolve(options.targetDir);
  const file = targetFile(
    options.kind,
    options.harness,
    lstatSync(dir, { throwIfNoEntry: false }) ? realpathSync(dir) : dir,
  );
  const current = readJsonOrEmpty(file);
  const next = computeNext(options.kind, options.harness, current, command, Boolean(options.undo));
  const summary = {
    kind: options.kind,
    harness: options.harness,
    action: options.undo ? 'undo' : 'apply',
    file,
    beforeDigest: digest(current),
    afterDigest: digest(next),
  };
  const confirmation = digest(summary);

  if (!options.confirm) {
    return {
      ...summary,
      confirmation,
      applied: false,
      preview: options.undo
        ? { remove: options.kind === 'hooks' ? HOOK_MARKER : options.harness }
        : computeNext(options.kind, options.harness, {}, command, false),
    };
  }
  if (options.confirm !== confirmation)
    fail(409, 'changed', 'Configuration changed since preview. Run setup preview again.');

  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = join(dirname(file), '.proofsheet-' + randomUUID());
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(tmp, file);
  return { ...summary, confirmation, applied: true };
}

export async function pickupCommand(
  root: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  values: ReturnType<typeof import('./main.ts').parseCommand>['values'],
) {
  if (values.detect) {
    if (Object.keys(values).some((flag) => flag !== 'detect' && flag !== 'json')) {
      throw usage('--detect cannot be combined with setup mutation flags');
    }
    const service = await findService(root);
    return detectPickupSetup({
      root,
      env,
      cwd,
      serviceRunning: Boolean(service),
      servicePickupConfigured: Boolean(service?.info.pickupConfigured),
      ...(service ? { servicePickupDigest: service.info.pickupDigest ?? null } : {}),
    });
  }
  if (!values.harness)
    throw usage('setup pickup requires --detect or --harness orca|paseo|mailbox|nextTurn|custom');

  return runPickupSetup({
    root,
    env,
    harness: values.harness as PickupHarness,
    bin: values.bin,
    id: values.id,
    envVar: values.env,
    label: values.label,
    hostId: values['host-id'],
    undo: values.undo,
    confirm: values.confirm,
  });
}

function tryDetectOrcaBinary(env: NodeJS.ProcessEnv): string | undefined {
  const candidates = [
    env.ORCA_CLI_COMMAND?.trim(),
    '/Applications/Orca.app/Contents/Resources/bin/orca',
  ].filter((c): c is string => Boolean(c));
  for (const candidate of candidates) {
    try {
      checkBinary(candidate);
      return candidate;
    } catch {
      // Keep checking remaining candidates.
    }
  }
  return undefined;
}

function detectOrcaBinary(env: NodeJS.ProcessEnv): string {
  const found = tryDetectOrcaBinary(env);
  if (found) return found;
  fail(422, 'binary', 'Could not locate a verified Orca CLI binary. Pass --bin /absolute/path/to/orca.');
}

export type DetectedPickupHarness = {
  harness: PickupHarness | 'orcaTerminal';
  setupHarness: PickupHarness;
  surface: 'orca-chat' | 'orca-terminal' | 'paseo' | 'terminal-mailbox' | 'terminal-next-turn' | 'custom';
  id?: string;
  configured: boolean;
  binary?: string;
  needsBinaryPath: boolean;
  previewCommand: string | null;
};

export type PickupDetectResult = {
  kind: 'pickup';
  action: 'detect';
  disabled: boolean;
  file: string;
  configured: boolean;
  configuredHarnesses: string[];
  serviceRunning: boolean;
  servicePickupConfigured: boolean;
  restartRequired: boolean;
  detected: DetectedPickupHarness[];
  recommended: {
    harness: PickupHarness;
    surface: DetectedPickupHarness['surface'];
    binary?: string;
    needsBinaryPath: boolean;
    previewCommand: string;
  } | null;
  status: 'disabled' | 'ready' | 'restart_required' | 'setup_available' | 'ambiguous' | 'none';
};

/**
 * Strictly read-only inspection of the current caller harness and host pickup
 * configuration. Never writes files and never returns raw session IDs or tokens.
 */
export function detectPickupSetup(options: {
  root: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  serviceRunning?: boolean;
  servicePickupConfigured?: boolean;
  servicePickupDigest?: string | null;
}): PickupDetectResult {
  const file = pickupConfigPath(options.root, options.env);
  const serviceRunning = Boolean(options.serviceRunning);
  const servicePickupConfigured = Boolean(options.servicePickupConfigured);
  const disabled = options.env.PROOFSHEET_PICKUP?.trim().toLowerCase() === 'off';
  if (disabled) {
    return {
      kind: 'pickup',
      action: 'detect',
      disabled: true,
      file,
      configured: false,
      configuredHarnesses: [],
      serviceRunning,
      servicePickupConfigured,
      restartRequired: false,
      detected: [],
      recommended: null,
      status: 'disabled',
    };
  }

  const config = loadPickupConfig(options.root, options.env);
  const configuredHarnesses: string[] = [];
  if (config?.orca) configuredHarnesses.push('orca');
  if (config?.orcaTerminal) configuredHarnesses.push('orcaTerminal');
  if (config?.paseo) configuredHarnesses.push('paseo');
  if (config?.mailbox) configuredHarnesses.push('mailbox');
  if (config?.nextTurn) configuredHarnesses.push('nextTurn');
  if (config?.custom) {
    for (const id of Object.keys(config.custom).sort()) configuredHarnesses.push(`custom:${id}`);
  }
  const configured = configuredHarnesses.length > 0;
  const currentPickupDigest = pickupConfigDigest(config);
  const restartRequired =
    serviceRunning &&
    (options.servicePickupDigest !== undefined
      ? options.servicePickupDigest !== currentPickupDigest
      : configured && !servicePickupConfigured);

  const caller = detectCallerFromEnv(options.env, config, options.cwd);
  const detected: DetectedPickupHarness[] = [];
  const orcaBin = config?.orca?.bin ?? tryDetectOrcaBinary(options.env);

  if (caller.orca) {
    const isConfigured = Boolean(config?.orca);
    const needsBinaryPath = !isConfigured && !orcaBin;
    detected.push({
      harness: 'orca',
      setupHarness: 'orca',
      surface: 'orca-chat',
      configured: isConfigured,
      ...(orcaBin ? { binary: orcaBin } : {}),
      needsBinaryPath,
      previewCommand: isConfigured
        ? null
        : needsBinaryPath
          ? 'proofsheet setup pickup --harness orca --bin /absolute/path/to/orca'
          : 'proofsheet setup pickup --harness orca',
    });
  }

  if (caller.paseo) {
    const isConfigured = Boolean(config?.paseo);
    detected.push({
      harness: 'paseo',
      setupHarness: 'paseo',
      surface: 'paseo',
      configured: isConfigured,
      ...(config?.paseo?.bin ? { binary: config.paseo.bin } : {}),
      needsBinaryPath: !isConfigured,
      previewCommand: isConfigured
        ? null
        : 'proofsheet setup pickup --harness paseo --bin /absolute/path/to/paseo',
    });
  }

  if (options.env.ORCA_TERMINAL_HANDLE?.trim()) {
    const terminalBin = config?.orcaTerminal?.bin ?? orcaBin;
    const isConfigured = Boolean(config?.orca || config?.orcaTerminal);
    const needsBinaryPath = !isConfigured && !terminalBin;
    detected.push({
      harness: 'orcaTerminal',
      setupHarness: 'orca',
      surface: 'orca-terminal',
      configured: isConfigured,
      ...(terminalBin ? { binary: terminalBin } : {}),
      needsBinaryPath,
      previewCommand: isConfigured
        ? null
        : needsBinaryPath
          ? 'proofsheet setup pickup --harness orca --bin /absolute/path/to/orca'
          : 'proofsheet setup pickup --harness orca',
    });
  }
  if (caller.terminal && options.env.PROOFSHEET_TERMINAL_CONVERSATION_ID?.trim()) {
    if (caller.terminal.capability) {
      const isConfigured = Boolean(config?.nextTurn);
      detected.push({
        harness: 'nextTurn',
        setupHarness: 'nextTurn',
        surface: 'terminal-next-turn',
        configured: isConfigured,
        ...(config?.nextTurn?.bin ? { binary: config.nextTurn.bin } : {}),
        needsBinaryPath: !isConfigured,
        previewCommand: isConfigured
          ? null
          : 'proofsheet setup pickup --harness nextTurn --bin /absolute/path/to/adapter',
      });
    } else {
      const isConfigured = Boolean(config?.mailbox);
      detected.push({
        harness: 'mailbox',
        setupHarness: 'mailbox',
        surface: 'terminal-mailbox',
        configured: isConfigured,
        ...(config?.mailbox?.bin ? { binary: config.mailbox.bin } : {}),
        needsBinaryPath: !isConfigured,
        previewCommand: isConfigured
          ? null
          : 'proofsheet setup pickup --harness mailbox --bin /absolute/path/to/adapter',
      });
    }
  }

  if (caller.custom) {
    for (const match of caller.custom) {
      const route = config?.custom?.[match.id];
      detected.push({
        harness: 'custom',
        setupHarness: 'custom',
        surface: 'custom',
        id: match.id,
        configured: Boolean(route),
        ...(route?.bin ? { binary: route.bin } : {}),
        needsBinaryPath: false,
        previewCommand: null,
      });
    }
  }

  let status: PickupDetectResult['status'];
  let recommended: PickupDetectResult['recommended'] = null;
  if (detected.length > 1) {
    status = 'ambiguous';
  } else if (detected.length === 0) {
    status = 'none';
  } else {
    const only = detected[0]!;
    if (!only.configured && only.previewCommand) {
      status = 'setup_available';
      recommended = {
        harness: only.setupHarness,
        surface: only.surface,
        ...(only.binary ? { binary: only.binary } : {}),
        needsBinaryPath: only.needsBinaryPath,
        previewCommand: only.previewCommand,
      };
    } else if (restartRequired) {
      status = 'restart_required';
    } else {
      status = 'ready';
    }
  }

  return {
    kind: 'pickup',
    action: 'detect',
    disabled: false,
    file,
    configured,
    configuredHarnesses,
    serviceRunning,
    servicePickupConfigured,
    restartRequired,
    detected,
    recommended,
    status,
  };
}

export function runPickupSetup(options: {
  root: string;
  env: NodeJS.ProcessEnv;
  harness: PickupHarness;
  bin?: string;
  id?: string;
  envVar?: string;
  label?: string;
  hostId?: string;
  undo?: boolean;
  confirm?: string;
}) {
  const file = pickupConfigPath(options.root, options.env);
  const current = readPickupFile(file) ?? {};
  const next = structuredClone(current);
  const hostId =
    options.hostId?.trim() || (typeof next.hostId === 'string' && next.hostId.trim()) || defaultHostId();
  if (!isToken(hostId)) fail(422, 'hostId', 'hostId must be a safe token.');
  next.v = 1;
  next.hostId = hostId;

  const { harness } = options;
  if (!['orca', 'paseo', 'mailbox', 'nextTurn', 'custom'].includes(harness)) {
    fail(422, 'harness', `Pickup setup supports orca, paseo, mailbox, nextTurn or custom (not ${harness}).`);
  }

  if (harness === 'custom') {
    const id = options.id?.trim();
    if (!id || !/^[a-z0-9][a-z0-9._-]{0,31}$/.test(id)) {
      fail(422, 'id', 'Custom pickup setup requires --id NAME (lowercase alphanumeric, dots, dashes).');
    }
    const existingCustom =
      next.custom && typeof next.custom === 'object' && !Array.isArray(next.custom)
        ? { ...(next.custom as Record<string, unknown>) }
        : {};
    if (options.undo) {
      delete existingCustom[id];
      if (Object.keys(existingCustom).length === 0) delete next.custom;
      else next.custom = existingCustom;
    } else {
      const envVar = options.envVar?.trim();
      if (!envVar || !/^[A-Z][A-Z0-9_]{1,63}$/.test(envVar)) {
        fail(422, 'env', 'Custom pickup setup requires --env UPPERCASE_ENV_VAR.');
      }
      const bin = options.bin?.trim();
      if (!bin) fail(422, 'bin', 'Custom pickup setup requires --bin /absolute/path/to/adapter.');
      try {
        checkBinary(bin);
      } catch (error) {
        fail(422, 'bin', (error as Error).message);
      }
      const label = options.label?.trim() || id;
      if ([...label].length > 64) fail(422, 'label', 'Use at most 64 characters for the adapter label.');
      existingCustom[id] = { label, envVar, bin };
      next.custom = existingCustom;
    }
  } else if (options.undo) {
    delete next[harness];
  } else {
    const bin = options.bin?.trim() || (harness === 'orca' ? detectOrcaBinary(options.env) : '');
    if (!bin) fail(422, 'bin', `Pickup setup for ${harness} requires --bin /absolute/path.`);
    try {
      checkBinary(bin);
    } catch (error) {
      fail(422, 'bin', (error as Error).message);
    }
    next[harness] = { bin };
  }

  const summary = {
    kind: 'pickup' as const,
    harness,
    ...(options.id ? { id: options.id.trim() } : {}),
    action: options.undo ? ('undo' as const) : ('apply' as const),
    file,
    beforeDigest: digest(current),
    afterDigest: digest(next),
  };
  const confirmation = digest(summary);

  if (!options.confirm) {
    return {
      ...summary,
      confirmation,
      applied: false,
      preview: next,
    };
  }
  if (options.confirm !== confirmation)
    fail(409, 'changed', 'Configuration changed since preview. Run setup pickup preview again.');

  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = join(dirname(file), '.proofsheet-' + randomUUID());
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(tmp, file);
  return { ...summary, confirmation, applied: true, restartRequired: true };
}
