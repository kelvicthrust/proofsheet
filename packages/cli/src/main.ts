import { parseStrict } from '../../contracts/src/index.ts';
// Argument parsing, command behavior and human or JSON output.

import { realpath, stat, readFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import {
  compareSemver,
  ensureService,
  exchange,
  findService,
  LOCK_HELD_EXIT,
  stopService,
  unreachable,
  type Call,
  type Running,
  type Settings,
} from './client.ts';
import { CliError, envelope, exitCode, statusOf, usage } from './errors.ts';
import { DEFAULT_WAIT_MS, MAX_WAIT_MS, waitForWork, type Work } from './poll.ts';
import { PROTOCOL, VERSION } from './protocol.ts';
import { startService } from './service.ts';
import {
  beginOperation,
  checkRoot,
  loadHandle,
  pendingOperations,
  readManifest,
  removeHandle,
  saveHandle,
  stateRoot,
  type Handle,
} from './state.ts';

export type Io = {
  env: NodeJS.ProcessEnv;
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  stdin: () => Promise<string>;
};

export const HELP = `proofsheet ${VERSION} - local review service

Usage: proofsheet <command> [flags] [-- <source>]
       proofsheet [list]                 list reviews
       proofsheet <file.html|file.json>  same as open

Publish
  libraries [--library ID] [--search TERMS]    inspect local whiteboard libraries
  design | playbook [name]           print authoring guidance
  export --out PATH [--confirm HASH] -- SOURCE  review, then save offline HTML
  share    [--public|--private|--password-file F] [--site ID (--credential H|--update-key-file F)]
           [--rotate-password] [--unpublish] [--confirm HASH] -- SOURCE
  validate [--workspace DIR] -- SOURCE     check a source without starting the service
  open     [--workspace DIR] [--new] [--reopen] [--base N] [--watch|--no-watch]
           [--bind-source auto|orca|paseo|terminal|NAME|custom:NAME] [--handle H] -- SOURCE
  revise   --base N [--review ID] [--link] [open flags] -- SOURCE
  reopen   [--workspace DIR] -- SOURCE     reopen an ended review (owner-authorized)
  link     --review ID                     issue a fresh sign-in link

Listen and answer
  poll     --review ID (--owner NAME [--takeover] | --handle H) [--timeout-ms MS]
           [--agent-reply TEXT | --agent-reply-file FILE]
  resume   --review ID [--claim [--owner NAME]]
  claim    --review ID --owner NAME [--takeover]
  renew    --handle H
  release  --handle H
  ack      --handle H (--item ID:VERSION ... | --input FILE|-)
  reply    --handle H (--agent-reply TEXT | --agent-reply-file FILE | --input FILE|-)

Manage
  status   --review ID [--renew --handle H]
  end      --review ID --epoch N --head N [--handle H]
  remove   --review ID [--confirm HASH]    preview, then remove closed review history
  backup   --out DIR                       create a verified SQLite + blob backup
  restore  --from DIR [--to STATE_DIR] [--rotate-identity] [--confirm HASH]
  update   [--check]                       check installed version and protocol
  setup    hooks|plugin|pickup (--detect | --harness NAME [--target DIR] [--bin PATH]
           [--id NAME --env VAR --label TEXT] [--host-id NAME] [--undo] [--confirm HASH])
  unbind   --review ID
  pickup   --review ID --input FILE|-      check or claim a next-turn terminal ticket
  server   [--port N]                      run the service in the foreground
  stop

revise --review ID updates that review from SOURCE, even in a new folder.
open stops when an open review has the same project and key. --new starts another.
--review ID may be replaced by -- SOURCE [--workspace DIR] where a review is located.
--port N applies when a command starts the service. --json prints one typed result.
No browser is opened; open and link print the address.
Environment: PROOFSHEET_HOME, PROOFSHEET_PORT, PROOFSHEET_PUBLIC_URL,
PROOFSHEET_ALLOWED_HOSTS, PROOFSHEET_NO_OPEN, PROOFSHEET_IDLE_TIMEOUT_MS,
PROOFSHEET_DISCONNECT_GRACE_MS, PROOFSHEET_SHARE_API_URL,
PROOFSHEET_PICKUP, PROOFSHEET_PICKUP_CONFIG, PROOFSHEET_PICKUP_ORCA_BIN.
Exit: 0 ok, 2 usage or invalid, 3 denied, 4 conflict or ended, 5 unavailable
or uncertain, 6 incompatible protocol.`;

const OPTIONS = {
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  versionUpper: { type: 'boolean', short: 'V' },
  review: { type: 'string' },
  workspace: { type: 'string' },
  base: { type: 'string' },
  epoch: { type: 'string' },
  head: { type: 'string' },
  owner: { type: 'string' },
  handle: { type: 'string' },
  port: { type: 'string' },
  input: { type: 'string' },
  library: { type: 'string' },
  search: { type: 'string' },
  out: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  confirm: { type: 'string' },
  after: { type: 'string' },
  item: { type: 'string', multiple: true },
  'timeout-ms': { type: 'string' },
  'agent-reply': { type: 'string' },
  'agent-reply-file': { type: 'string' },
  'bind-source': { type: 'string' },
  harness: { type: 'string' },
  target: { type: 'string' },
  bin: { type: 'string' },
  id: { type: 'string' },
  env: { type: 'string' },
  label: { type: 'string' },
  'host-id': { type: 'string' },
  site: { type: 'string' },
  'password-file': { type: 'string' },
  credential: { type: 'string' },
  'update-key-file': { type: 'string' },
  'token-file': { type: 'string' },
  takeover: { type: 'boolean' },
  claim: { type: 'boolean' },
  renew: { type: 'boolean' },
  reopen: { type: 'boolean' },
  new: { type: 'boolean' },
  link: { type: 'boolean' },
  watch: { type: 'boolean' },
  'no-watch': { type: 'boolean' },
  'no-open': { type: 'boolean' },
  'no-gate': { type: 'boolean' },
  'rotate-identity': { type: 'boolean' },
  check: { type: 'boolean' },
  detect: { type: 'boolean' },
  undo: { type: 'boolean' },
  public: { type: 'boolean' },
  private: { type: 'boolean' },
  'rotate-password': { type: 'boolean' },
  unpublish: { type: 'boolean' },
} as const;

type Flag = keyof typeof OPTIONS;

const LOCATOR: Flag[] = ['review', 'workspace'];
const OPEN: Flag[] = [
  'workspace',
  'base',
  'reopen',
  'handle',
  'watch',
  'no-watch',
  'no-open',
  'no-gate',
  'bind-source',
  'port',
];
const COMMANDS: Record<string, Flag[]> = {
  libraries: ['library', 'search'],
  design: [],
  playbook: [],
  export: ['workspace', 'out', 'confirm'],
  share: [
    'workspace',
    'public',
    'private',
    'password-file',
    'site',
    'credential',
    'update-key-file',
    'token-file',
    'rotate-password',
    'unpublish',
    'confirm',
  ],
  validate: ['workspace'],
  open: [...OPEN, 'new'],
  revise: [...OPEN, 'review', 'link'],
  reopen: OPEN,
  list: [],
  status: [...LOCATOR, 'renew', 'handle'],
  link: [...LOCATOR, 'port'],
  claim: [...LOCATOR, 'owner', 'takeover', 'port'],
  renew: ['review', 'handle'],
  release: ['review', 'handle'],
  resume: [...LOCATOR, 'after', 'claim', 'owner', 'port'],
  poll: [...LOCATOR, 'owner', 'takeover', 'handle', 'timeout-ms', 'agent-reply', 'agent-reply-file', 'port'],
  ack: ['review', 'handle', 'item', 'input'],
  reply: ['review', 'handle', 'input', 'agent-reply', 'agent-reply-file'],
  end: [...LOCATOR, 'epoch', 'head', 'handle'],
  remove: [...LOCATOR, 'confirm'],
  backup: ['out'],
  restore: ['from', 'to', 'rotate-identity', 'confirm'],
  update: ['check'],
  setup: ['detect', 'harness', 'target', 'bin', 'id', 'env', 'label', 'host-id', 'undo', 'confirm'],
  unbind: LOCATOR,
  pickup: [...LOCATOR, 'input'],
  server: ['port'],
  stop: [],
};

type Values = ReturnType<typeof parseCommand>['values'];

export function parseCommand(argv: string[]) {
  const end = argv.indexOf('--');
  const literal = end === -1 ? [] : argv.slice(end + 1);
  let parsed;
  try {
    parsed = parseArgs({
      args: end === -1 ? argv : argv.slice(0, end),
      options: OPTIONS,
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    throw usage((error as Error).message);
  }
  const { values, positionals } = parsed;
  let command = positionals[0];
  let sources = [...positionals.slice(1), ...literal];
  if (command === undefined) command = literal.length > 0 ? 'open' : 'list';
  else if (command !== 'help' && !Object.hasOwn(COMMANDS, command)) {
    if (!/\.(html?|json)$/i.test(command)) throw usage(`Unknown command: ${command}. See --help.`);
    sources = [command, ...sources];
    command = 'open';
  }
  if (!values.help && !values.version && !values.versionUpper && command !== 'help') {
    const allowed = new Set<string>([...(COMMANDS[command] ?? []), 'json']);
    for (const flag of Object.keys(values)) {
      if (!allowed.has(flag)) throw usage(`--${flag} does not apply to ${command}`);
    }
  }
  if (sources.length > 1) throw usage('Give one source. Quote paths that contain spaces.');
  return { command, source: sources[0], values };
}

function integer(value: string | undefined, name: string, minimum: number): number | undefined {
  if (value === undefined) return undefined;
  const number = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(number) || number < minimum) {
    throw usage(`${name} must be an integer of at least ${minimum}`);
  }
  return number;
}

export function settingsFrom(values: Values, env: NodeJS.ProcessEnv): Settings {
  const settings: Settings = {};
  const port = integer(values.port ?? (env.PROOFSHEET_PORT || undefined), 'port', 0);
  if (port !== undefined) {
    if (port > 65_535) throw usage('port must be at most 65535');
    settings.port = port;
  }
  const url = env.PROOFSHEET_PUBLIC_URL;
  if (url === '') settings.publicOrigin = '';
  else if (url !== undefined) {
    const parsed = URL.canParse(url) ? new URL(url) : undefined;
    if (
      parsed?.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash
    ) {
      throw usage('PROOFSHEET_PUBLIC_URL must be a bare https origin');
    }
    settings.publicOrigin = parsed.origin;
  }
  const allowed = env.PROOFSHEET_ALLOWED_HOSTS?.trim();
  if (allowed) {
    const hosts = allowed.split(/\s+/).filter(Boolean);
    if (hosts.some((h) => h === '*' || h.includes('*') || /[\s/\\]/.test(h))) {
      throw usage('PROOFSHEET_ALLOWED_HOSTS does not allow wildcards or paths');
    }
    settings.allowedHosts = hosts;
  }
  return settings;
}

async function physical(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return path;
    throw error;
  }
}

/**
 * Resolves the workspace physically but keeps the source's path inside it, so
 * the host can still reject links that escape the workspace.
 */
export async function locateSource(source: string, workspace: string | undefined, cwd: string) {
  const path = resolve(cwd, source);
  const lexicalRoot = workspace === undefined ? dirname(path) : resolve(cwd, workspace);
  const root = await physical(lexicalRoot);
  const inside = relative(lexicalRoot, path);
  const contained = inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
  return {
    path: contained ? join(root, inside) : join(await physical(dirname(path)), basename(path)),
    workspace: root,
  };
}

async function locator(values: Values, source: string | undefined, cwd: string) {
  if ((values.review === undefined) === (source === undefined)) {
    throw usage('Give either --review ID or -- SOURCE');
  }
  if (source !== undefined) return locateSource(source, values.workspace, cwd);
  if (values.workspace !== undefined) throw usage('--workspace applies to a source path');
  return { review: values.review };
}

async function readText(path: string, io: Io): Promise<string> {
  const limit = 2 * 1024 * 1024;
  const tooLarge = () => new CliError(413, 'too_large', 'Structured input exceeds 2 MiB');
  if (path !== '-') {
    const file = resolve(io.cwd, path);
    const stats = await stat(file);
    if (!stats.isFile()) throw usage(`Not a regular file: ${path}`);
    if (stats.size > limit) throw tooLarge();
    return readFile(file, 'utf8');
  }
  const text = await io.stdin();
  if (Buffer.byteLength(text) > limit) throw tooLarge();
  return text;
}

async function readInput(path: string, io: Io, fields: string[]): Promise<Record<string, unknown>> {
  let input: unknown;
  try {
    input = parseStrict(await readText(path, io));
  } catch (error) {
    if (error instanceof SyntaxError) throw usage('--input is not valid JSON');
    throw error;
  }
  if (
    typeof input !== 'object' ||
    input === null ||
    Array.isArray(input) ||
    Object.keys(input).sort().join() !== [...fields].sort().join()
  ) {
    throw usage(`--input must be an object with exactly: ${fields.join(', ')}`);
  }
  return input as Record<string, unknown>;
}

async function replyInput(values: Values, io: Io): Promise<Record<string, unknown> | undefined> {
  const given = [values['agent-reply'], values['agent-reply-file'], values.input].filter(
    (value) => value !== undefined,
  );
  if (given.length === 0) return undefined;
  if (given.length > 1) throw usage('Give only one reply source');
  if (values.input !== undefined) return readInput(values.input, io, ['text', 'items']);
  const file = values['agent-reply-file'];
  const text = file === undefined ? values['agent-reply'] : await readText(file, io);
  return { text, items: [] };
}

async function ackInput(values: Values, io: Io): Promise<Record<string, unknown>> {
  if ((values.item === undefined) === (values.input === undefined)) {
    throw usage('Give either --item ID:VERSION or --input');
  }
  if (values.input !== undefined) return readInput(values.input, io, ['items']);
  const items = (values.item ?? []).map((entry) => {
    const [id, version, extra] = entry.split(':');
    if (!id || version === undefined || extra !== undefined) throw usage('--item is ID:VERSION');
    return { id, version: integer(version, 'item version', 1) };
  });
  return { items };
}

/** Sends a mutation under an operation ID that survives an uncertain outcome. */
async function mutate(
  root: string,
  call: Call,
  command: 'ack' | 'reply',
  review: string,
  lease: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  const operation = await beginOperation(root, command, review, body);
  const { operationId } = operation;
  try {
    const result = await call(command, { review, operationId, lease, ...body });
    await operation.clear();
    return result;
  } catch (error) {
    const status = statusOf(error) ?? 500;
    // A reused ID was uncertain before; a later refusal does not settle it.
    if (status < 500 && status !== 429 && !operation.reused) await operation.clear();
    else if (error instanceof Error) Object.assign(error, { operationId });
    throw error;
  }
}

function resumeMessage(review: string): string {
  return `Resume Proofsheet review ${review} on this host and check outstanding feedback.`;
}

async function execute(argv: string[], io: Io, root: string): Promise<unknown> {
  const { command, source, values } = parseCommand(argv);

  if (command === 'libraries') {
    if (source) throw usage('Use --library ID or --search TERMS');
    const { catalog, searchLibraries } = await import('../../host/src/boards/libraries.ts');
    const { items, libraries, skipped } = catalog(resolve(root, 'excalidraw-libraries'));
    return { libraries, skipped, results: searchLibraries(items, values) };
  }
  if (command === 'playbook' || command === 'design') {
    const { guide } = await import('./guide.ts');
    if (command === 'design' && source) throw usage('design does not take a source');
    return guide(command === 'design' ? 'design' : source);
  }
  if (command === 'update') {
    if (source) throw usage('update does not take a source');
    if (!values.check)
      throw new CliError(
        403,
        'manual_upgrade',
        'Automatic upgrades are disabled. Use `proofsheet update --check` and upgrade explicitly.',
      );
    const service = await findService(root);
    return {
      cliVersion: VERSION,
      protocol: PROTOCOL,
      serviceVersion: service?.info.version ?? null,
      serviceRunning: Boolean(service),
      telemetry: false,
      upgradeAvailable: false,
    };
  }
  if (command === 'setup') {
    if (source === 'pickup') {
      const { pickupCommand } = await import('./setup.ts');
      return pickupCommand(root, io.env, io.cwd, values);
    }
    if (values.detect) throw usage('--detect only applies to setup pickup');
    if (source !== 'hooks' && source !== 'plugin')
      throw usage('Specify `setup hooks`, `setup plugin` or `setup pickup`');
    if (!values.harness || !values.target) throw usage('setup requires --harness NAME and --target DIR');
    const { runSetup } = await import('./setup.ts');
    return runSetup({
      kind: source,
      harness: values.harness as import('./setup.ts').Harness,
      targetDir: resolve(io.cwd, values.target),
      undo: values.undo,
      confirm: values.confirm,
    });
  }
  if (command === 'restore') {
    if (source) throw usage('restore does not take a source');
    if (!values.from) throw usage('restore requires --from DIR');
    const { restoreBackup } = await import('../../host/src/store/maintenance.ts');
    return restoreBackup(resolve(io.cwd, values.from), values.to ? resolve(io.cwd, values.to) : root, {
      confirm: values.confirm,
      rotateIdentity: values['rotate-identity'],
    });
  }
  if (command === 'share') {
    const apiUrl = io.env.PROOFSHEET_SHARE_API_URL?.trim();
    if (!apiUrl) {
      throw new CliError(
        403,
        'share_disabled',
        'Hosted sharing is disabled by default. Configure PROOFSHEET_SHARE_API_URL only for a separately authorized provider.',
      );
    }
    const { executeShare, previewShare, resolveShareMode, validateShareSiteId } = await import('./share.ts');
    if (values.site !== undefined && !values.site) throw usage('Supply a nonempty site ID');
    if (values['password-file'] !== undefined && !values['password-file'])
      throw usage('Supply a password file');
    if (values.credential !== undefined && !values.credential)
      throw usage('Supply a nonempty credential handle');
    if (values.credential !== undefined && values['update-key-file'] !== undefined)
      throw usage('Supply either --credential or --update-key-file, not both');
    if (values.site && values['token-file'] !== undefined)
      throw usage('Creation token is not valid for updates');
    if (
      !values.site &&
      (values.credential !== undefined ||
        values['update-key-file'] !== undefined ||
        values['rotate-password'])
    )
      throw usage('Update options require --site ID');
    if (values['rotate-password'] && values.public) throw usage('Cannot rotate a public password');
    if (values.unpublish) {
      if (
        source !== undefined ||
        values.public ||
        values.private ||
        values['password-file'] ||
        values['rotate-password']
      )
        throw usage('--unpublish cannot be combined with a source file or password flags');
      if (!values.site) throw usage('--unpublish requires --site ID');
      const siteId = validateShareSiteId(values.site);
      const preview = previewShare({
        provider: new URL(apiUrl).origin,
        action: 'withdraw',
        snapshotDigest: 'withdraw',
        audience: 'locked-placeholder',
        siteId,
      });
      if (!values.confirm) return preview;
      if (values.confirm !== preview.confirmation)
        throw new CliError(409, 'changed', 'Confirmation hash does not match preview.');
      const updateKey = values['update-key-file'] ? await readText(values['update-key-file'], io) : undefined;
      return executeShare({
        apiUrl,
        stateRoot: root,
        action: 'withdraw',
        snapshotDigest: 'withdraw',
        siteId,
        credentialHandle: values.credential,
        updateKey,
      });
    }
    if (!source) throw usage('share requires -- SOURCE (or --unpublish --site ID)');
    const { snapshot } = await import('./portable.ts');
    const input = await locateSource(source, values.workspace, io.cwd);
    const { digest } = await import('../../host/src/ingest.ts');
    const previewExport = await snapshot(input, join(io.cwd, '.proofsheet-share-preview.html'), root);
    const password = values['password-file'] ? await readText(values['password-file'], io) : undefined;
    const { mode, generatedPassword } = resolveShareMode({
      isPublic: values.public,
      isPrivate: values.private || (values['rotate-password'] && password === undefined),
      password,
    });
    const preserve =
      values.site &&
      !values.public &&
      !values.private &&
      password === undefined &&
      !values['rotate-password'];
    const action = values.site ? 'replace' : 'create';
    const siteId = values.site ? validateShareSiteId(values.site) : undefined;
    const preview = previewShare({
      provider: new URL(apiUrl).origin,
      action,
      snapshotDigest: previewExport.contentHash,
      rotatePassword: Boolean(values['rotate-password']),
      audience: preserve ? 'preserve' : mode.kind === 'private' ? 'password' : 'public',
      siteId,
      bytes: previewExport.bytes,
    });
    if (!values.confirm) return { ...preview, warnings: previewExport.warnings };
    if (values.confirm !== preview.confirmation)
      throw new CliError(409, 'changed', 'Source or audience changed since preview.');
    const token = values['token-file'] ? (await readText(values['token-file'], io)).trim() : undefined;
    const updateKey = values['update-key-file']
      ? (await readText(values['update-key-file'], io)).trim()
      : undefined;
    const { mkdtemp: mkTmp, rm: rmTmp } = await import('node:fs/promises');
    const { tmpdir: sysTmp } = await import('node:os');
    const stageDir = await mkTmp(join(sysTmp(), 'ps-share-'));
    try {
      const stagedPath = join(stageDir, 'snapshot.html');
      const expPreview = await snapshot(input, stagedPath, root);
      if ('confirmation' in expPreview) await snapshot(input, stagedPath, root, expPreview.confirmation);
      const html = await readFile(stagedPath, 'utf8');
      if (digest(html) !== preview.snapshotDigest)
        throw new CliError(409, 'changed', 'Snapshot changed since preview.');
      return await executeShare({
        apiUrl,
        stateRoot: root,
        action,
        html,
        snapshotDigest: previewExport.contentHash,
        mode: preserve ? undefined : mode,
        generatedPassword,
        siteId,
        token,
        credentialHandle: values.credential,
        updateKey,
        rotatePassword: values['rotate-password'],
      });
    } finally {
      await rmTmp(stageDir, { recursive: true, force: true });
    }
  }
  const takesSource = ['validate', 'open', 'revise', 'reopen', 'export'];
  const takesLocator = ['status', 'link', 'claim', 'resume', 'poll', 'end', 'unbind', 'pickup', 'remove'];
  if (source !== undefined && ![...takesSource, ...takesLocator].includes(command)) {
    throw usage(`${command} does not take a source`);
  }
  if (takesSource.includes(command) && source === undefined) throw usage('Give a source after --');

  if (command === 'export') {
    const { snapshot } = await import('./portable.ts');
    const input = await locateSource(source!, values.workspace, io.cwd);
    return snapshot(
      input,
      values.out ? resolve(io.cwd, values.out) : input.path + '.export.html',
      root,
      values.confirm,
    );
  }
  if (command === 'validate') {
    const { path, workspace } = await locateSource(source as string, values.workspace, io.cwd);
    const { inspectPacket } = await import('../../host/src/ingest.ts');
    return { valid: true, ...(await inspectPacket(path, workspace)) };
  }
  if (command === 'stop') return stopService(root);

  const settings = settingsFrom(values, io.env);
  let serviceVersion: string | undefined;
  let servicePickupConfigured = false;
  const through = (service: Running): Call => {
    serviceVersion = service.info.version;
    servicePickupConfigured = Boolean(service.info.pickupConfigured);
    return (name, args) => exchange(root, service.manifest, name, args);
  };
  const start = async () => through(await ensureService(root, settings, io.env));
  const attach = async () => {
    const service = await findService(root);
    if (!service) throw await unreachable(root);
    return through(service);
  };

  async function held(): Promise<Handle & { id: string }> {
    const id = values.handle;
    if (id === undefined) {
      throw usage(`${command} needs --handle from your own claim, resume --claim or poll`);
    }
    await checkRoot(root);
    const handle = await loadHandle(root, id);
    if (values.review !== undefined && values.review !== handle.review) {
      throw new CliError(409, 'lease_mismatch', 'That handle belongs to another review');
    }
    return { ...handle, id };
  }

  async function claim(call: Call, target: Record<string, unknown>, owner: string) {
    const claimed = (await call('claim', {
      ...target,
      owner,
      ...(values.takeover ? { takeover: true } : {}),
    })) as { lease: string; review: string };
    const id = await saveHandle(root, { review: claimed.review, lease: claimed.lease, owner });
    return { id, review: claimed.review, lease: claimed.lease, owner };
  }

  switch (command) {
    case 'open':
    case 'revise':
    case 'reopen': {
      const base = integer(values.base, '--base', 1);
      if (command === 'revise' && base === undefined) throw usage('revise requires --base N');
      if (values.review !== undefined && values.reopen)
        throw usage('An ended review reopens from its own source. Use reopen -- SOURCE');
      if (values.new && (base !== undefined || values.reopen || values.handle !== undefined))
        throw usage('--new starts a separate review, so it takes no --base, --reopen or --handle');
      if (values.watch && values['no-watch']) throw usage('Choose --watch or --no-watch');
      const bindSource = values['bind-source'];
      if (
        bindSource !== undefined &&
        !/^(auto|orca|paseo|terminal|(?:custom:)?[a-z0-9][a-z0-9._-]{0,31})$/.test(bindSource)
      ) {
        throw usage('--bind-source is auto, orca, paseo, terminal or a custom adapter name');
      }
      const target = await locateSource(source as string, values.workspace, io.cwd);
      const lease = values.handle === undefined ? undefined : (await held()).lease;
      const call = await start();
      // An older service ignores the review ID, so it could update whichever review owns this path.
      if (values.review !== undefined && serviceVersion && compareSemver(serviceVersion, VERSION) === -1)
        throw new CliError(
          426,
          'incompatible_service',
          'The running Proofsheet service is older and cannot update a review by ID. Restart it once its listeners finish.',
        );
      const { detectCallerFromEnv, hasCallerClaim, loadPickupConfig } =
        await import('../../host/src/pickup/config.ts');
      let pickupConfig: import('../../host/src/pickup/exec.ts').PickupConfig | undefined;
      try {
        pickupConfig = loadPickupConfig(root, io.env);
      } catch {
        // Explicit server validation handles malformed pickup config; keep open non-throwing unless strict.
      }
      const caller = detectCallerFromEnv(io.env, pickupConfig, io.cwd);
      const autoBind = bindSource === undefined && servicePickupConfigured && hasCallerClaim(caller);
      const effectiveBind = bindSource ?? (autoBind ? 'auto' : undefined);
      const isReopen = command === 'reopen' || values.reopen === true;
      const opened = (await call('open', {
        grant: command === 'open' || command === 'reopen' || values.link === true,
        ...target,
        ...(base === undefined ? {} : { base }),
        ...(isReopen ? { reopen: true } : {}),
        ...(values.review === undefined ? {} : { review: values.review }),
        ...(values.new ? { fresh: true } : {}),
        ...(lease === undefined ? {} : { lease }),
        ...(values.watch ? { watch: true } : {}),
        ...(values['no-watch'] ? { watch: false } : {}),
        ...(effectiveBind === undefined
          ? {}
          : { bindSource: effectiveBind, caller, ...(autoBind ? { bindOptional: true } : {}) }),
      })) as { review: string; url: string };
      // Only an explicit open, reopen or link hands out a sign-in grant.
      const url = command === 'revise' && !values.link ? opened.url.replace(/#.*$/, '') : opened.url;
      return {
        ...opened,
        url: values['no-gate'] ? url.replace(/(#|$)/, '?gate=0$1') : url,
        noOpen: Boolean(values['no-open'] || io.env.PROOFSHEET_NO_OPEN === '1'),
        resumeMessage: resumeMessage(opened.review),
      };
    }
    case 'list': {
      if (!(await checkRoot(root)) || !(await readManifest(root))) return [];
      return (await attach())('list', {});
    }
    case 'status': {
      const target = await locator(values, source, io.cwd);
      if (values.handle !== undefined && !values.renew) throw usage('--handle goes with --renew');
      const handle = values.renew ? await held() : undefined;
      const call = await attach();
      if (handle) await call('renew', { review: handle.review, lease: handle.lease });
      const status = (await call('status', target)) as { review: string };
      return {
        ...status,
        service: { version: serviceVersion, protocol: PROTOCOL },
        pendingOperations: await pendingOperations(root, status.review),
      };
    }
    case 'link': {
      const target = await locator(values, source, io.cwd);
      return (await start())('link', target);
    }
    case 'claim': {
      if (values.owner === undefined) throw usage('claim requires --owner NAME');
      const target = await locator(values, source, io.cwd);
      const { id, review } = await claim(await start(), target, values.owner);
      return { review, handle: id };
    }
    case 'renew': {
      const { review, lease, id } = await held();
      await (
        await attach()
      )('renew', { review, lease });
      return { review, handle: id, renewed: true };
    }
    case 'release': {
      const { review, lease, id } = await held();
      const call = await attach();
      try {
        await call('release', { review, lease });
      } catch (error) {
        if ([403, 409, 410].includes(statusOf(error) ?? 0)) await removeHandle(root, id);
        throw error;
      }
      await removeHandle(root, id);
      return { review, released: true };
    }
    case 'resume': {
      if (!values.claim && values.owner !== undefined) throw usage('--owner goes with --claim');
      let target: Record<string, unknown> = await locator(values, source, io.cwd);
      const call = await start();
      let handle: string | undefined;
      if (values.claim) {
        const claimed = await claim(call, target, values.owner ?? 'agent');
        handle = claimed.id;
        target = { review: claimed.review };
      }
      const work = (await call('resume', { ...target, after: integer(values.after, '--after', 0) })) as Work;
      return {
        ...work,
        ...(handle === undefined ? {} : { handle }),
        pendingOperations: await pendingOperations(root, work.review),
      };
    }
    case 'poll': {
      const explicitTimeout = integer(values['timeout-ms'], '--timeout-ms', 0);
      const timeoutMs = explicitTimeout ?? DEFAULT_WAIT_MS;
      if (timeoutMs > MAX_WAIT_MS) throw usage(`--timeout-ms is at most ${MAX_WAIT_MS}`);
      if ((values.owner === undefined) === (values.handle === undefined)) {
        throw usage('poll needs either --owner NAME or --handle H');
      }
      if (values.handle !== undefined && values.takeover) throw usage('--takeover needs --owner');
      const target =
        values.handle !== undefined && source === undefined
          ? undefined
          : await locator(values, source, io.cwd);
      const reply = await replyInput(values, io);
      const own = values.handle === undefined ? undefined : await held();
      const call = await start();
      let holder;
      if (own) {
        await call('renew', { review: own.review, lease: own.lease });
        holder = own;
      } else {
        try {
          holder = await claim(call, target ?? {}, values.owner as string);
        } catch (error) {
          if (statusOf(error) !== 410) throw error;
          return { status: 'ended', ...((await call('resume', target ?? {})) as object) };
        }
      }
      const { review, lease, id } = holder;
      const controller = new AbortController();
      const interrupt = () => controller.abort();
      process.once('SIGINT', interrupt);
      process.once('SIGTERM', interrupt);
      try {
        const replied = reply
          ? await mutate(root, call, 'reply', review, lease, { input: reply })
          : undefined;
        const outcome = await waitForWork({
          call,
          review,
          lease,
          timeoutMs,
          ...(explicitTimeout === undefined
            ? { extendOnConnectMs: DEFAULT_WAIT_MS, hardMaxMs: MAX_WAIT_MS }
            : {}),
          disconnectMs: integer(io.env.PROOFSHEET_DISCONNECT_GRACE_MS, 'disconnect grace', 0),
          signal: controller.signal,
        });
        if (!outcome.retained) await removeHandle(root, id);
        return {
          ...outcome.work,
          status: outcome.status,
          review,
          ...(outcome.retained ? { handle: id } : {}),
          ...(replied === undefined ? {} : { reply: replied }),
          ...(outcome.status === 'ended' || outcome.status === 'replaced'
            ? {}
            : { resumeMessage: resumeMessage(review) }),
        };
      } catch (error) {
        // Free a lease this call created; a caller's own handle stays theirs.
        if (!own) {
          await call('release', { review, lease }).catch(() => {});
          await removeHandle(root, id);
        }
        throw error;
      } finally {
        process.off('SIGINT', interrupt);
        process.off('SIGTERM', interrupt);
      }
    }
    case 'ack': {
      const body = await ackInput(values, io);
      const { review, lease } = await held();
      return mutate(root, await attach(), 'ack', review, lease, body);
    }
    case 'reply': {
      const input = await replyInput(values, io);
      if (!input) throw usage('reply needs --agent-reply, --agent-reply-file or --input');
      const { review, lease } = await held();
      return mutate(root, await attach(), 'reply', review, lease, { input });
    }
    case 'end': {
      const epoch = integer(values.epoch, '--epoch', 1);
      const head = integer(values.head, '--head', 1);
      if (epoch === undefined || head === undefined) throw usage('end requires --epoch and --head');
      const target = await locator(values, source, io.cwd);
      const lease = values.handle === undefined ? undefined : (await held()).lease;
      const guard = { epoch, head, ...(lease === undefined ? {} : { lease }) };
      return (await attach())('end', { ...target, ...guard });
    }
    case 'remove': {
      const target = await locator(values, source, io.cwd);
      return (await start())('remove', { ...target, ...(values.confirm ? { confirm: values.confirm } : {}) });
    }
    case 'backup': {
      if (!values.out) throw usage('backup requires --out DIR');
      return (await start())('backup', { out: resolve(io.cwd, values.out) });
    }
    case 'unbind': {
      const target = await locator(values, source, io.cwd);
      return (await attach())('unbind', target);
    }
    case 'pickup': {
      if (values.input === undefined) throw usage('pickup requires --input FILE|-');
      const target = await locator(values, source, io.cwd);
      let parsed: unknown;
      try {
        parsed = parseStrict(await readText(values.input, io));
      } catch (error) {
        if (error instanceof SyntaxError) throw usage('--input is not valid JSON');
        throw error;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw usage('--input must be a JSON object');
      const input = parsed as Record<string, unknown>;
      const result = (await (
        await attach()
      )('pickup', { ...target, input })) as {
        ticket: { operationId: string; review: string } | null;
        lease?: string;
      };
      if (result.lease && result.ticket) {
        const owner = typeof input.claim === 'string' ? input.claim : 'terminal';
        const handle = await saveHandle(root, {
          review: result.ticket.review,
          lease: result.lease,
          owner,
        });
        return { ticket: result.ticket, handle };
      }
      return { ticket: result.ticket };
    }
    default:
      throw usage(`Unknown command: ${command}`);
  }
}

// JSON.stringify escapes control characters, so review text cannot drive the terminal.
function plain(value: unknown): string {
  if (typeof value === 'string' && !/[\u0000-\u001f\u007f-\u009f]/.test(value)) return value;
  return JSON.stringify(value) ?? '';
}

export function human(result: unknown): string {
  if (Array.isArray(result)) {
    return result.length === 0 ? 'No reviews.' : result.map((entry) => plain(entry)).join('\n');
  }
  if (typeof result !== 'object' || result === null) return plain(result);
  return Object.entries(result)
    .map(([key, value]) =>
      Array.isArray(value) && value.length > 0
        ? [`${key}:`, ...value.map((entry) => `  - ${plain(entry)}`)].join('\n')
        : `${key}: ${plain(value)}`,
    )
    .join('\n');
}

async function serve(argv: string[], io: Io, root: string, json: boolean): Promise<number> {
  const { values, source } = parseCommand(argv);
  if (source !== undefined) throw usage('server does not take a source');
  const rawIdle = io.env.PROOFSHEET_IDLE_TIMEOUT_MS?.trim();
  const idle =
    rawIdle === '0' || rawIdle?.toLowerCase() === 'off'
      ? 0
      : integer(rawIdle || undefined, 'idle timeout', 1);
  const { loadPickupConfig } = await import('../../host/src/pickup/config.ts');
  const pickup = loadPickupConfig(root, io.env);
  const service = await startService({
    root,
    ...settingsFrom(values, io.env),
    idleTimeoutMs: idle ?? 30 * 60_000,
    ...(pickup ? { pickup } : {}),
    startHost: async (options) => (await import('../../host/src/index.ts')).startHost(options),
  });
  if (!service) {
    io.stderr('A service already holds this state root.\n');
    return LOCK_HELD_EXIT;
  }
  const stop = () => void service.stop().catch(() => {});
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, stop);
  const ready = { port: service.port, origin: service.origin };
  io.stdout(`${json ? JSON.stringify({ v: 1, ok: true, result: ready }) : human(ready)}\n`);
  try {
    await service.closed;
  } finally {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.off(signal, stop);
  }
  return 0;
}

/** Runs one command and returns its exit status. */
export async function main(argv: string[], io: Io): Promise<number> {
  const end = argv.indexOf('--');
  const json = argv.slice(0, end === -1 ? argv.length : end).includes('--json');
  try {
    const { command, values } = parseCommand(argv);
    if (values.help || command === 'help') {
      io.stdout(`${HELP}\n`);
      return 0;
    }
    if (values.version || values.versionUpper) {
      io.stdout(`${VERSION}\n`);
      return 0;
    }
    const root = stateRoot(io.env, io.cwd);
    if (command === 'server') return await serve(argv, io, root, json);
    const result = await execute(argv, io, root);
    io.stdout(`${json ? JSON.stringify({ v: 1, ok: true, result }) : human(result)}\n`);
    return 0;
  } catch (error) {
    const failure = envelope(error);
    if (json) io.stdout(`${JSON.stringify({ v: 1, ok: false, error: failure })}\n`);
    else {
      const { code, message, status: _status, retryable: _retryable, ...details } = failure;
      const extra = Object.keys(details).length > 0 ? `\n${human(details)}` : '';
      io.stderr(`proofsheet: ${code}: ${plain(message)}${extra}\n`);
    }
    return exitCode(failure.status);
  }
}
