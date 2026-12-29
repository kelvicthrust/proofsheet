// F8.04 & F8.05: Optional hooks and plugin setup with explicit target, preview,
// confirmation hash, and undo. Never modifies real global configurations unless
// explicitly targeted and confirmed.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync, renameSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { canonical, fail } from '../../contracts/src/index.ts';

export type SetupKind = 'hooks' | 'plugin';
export type Harness = 'claude' | 'codex' | 'opencode' | 'copilot' | 'vscode' | 'cursor';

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
