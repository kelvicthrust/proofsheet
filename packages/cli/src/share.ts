// F8.07–F8.11: Explicitly authorized hosted snapshot publisher adapter.
// Disabled for real public hosts by default: requires PROOFSHEET_SHARE_API_URL
// (e.g. a local fake provider in tests or a separately authorized provider) and
// owner confirmation bound to provider, snapshot digest, action and audience.
// Update keys returned on creation are stored privately under PROOFSHEET_HOME
// and surfaced only as local credential handles (docs/tech/quality.md).
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fail, canonical } from '../../contracts/src/index.ts';
import { digest } from '../../host/src/ingest.ts';

export type ShareMode = { kind: 'public' } | { kind: 'private'; password: string };
export type ShareAction = 'create' | 'replace' | 'changeProtection' | 'withdraw';

export type ShareResult = {
  action: ShareAction;
  provider: string;
  url?: string;
  siteId: string;
  protection: 'public' | 'password' | 'locked-placeholder';
  status: 'published' | 'updated' | 'withdrawn' | 'unknown';
  credentialHandle?: string;
  generatedPassword?: string;
  note?: string;
};

const TIMEOUT_MS = 30_000;
const SITE_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const CREDENTIAL_HANDLE_RE = /^sh_[a-f0-9]{24}$/;

type StoredCredential = {
  v: 1;
  provider: string;
  siteId: string;
  updateKey: string;
  createdAt: string;
};

function checkPrivateDir(dir: string, label: string) {
  const st = lstatSync(dir, { throwIfNoEntry: false });
  if (!st) return false;
  if (!st.isDirectory() || st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0) {
    fail(403, 'insecure_state', `${label} must be an owner-only directory (0700, not a symlink).`);
  }
  return true;
}

function ensurePrivateDir(dir: string, label: string) {
  if (!checkPrivateDir(dir, label)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    checkPrivateDir(dir, label);
  }
}

export function saveShareCredential(
  stateRoot: string,
  record: { provider: string; siteId: string; updateKey: string },
): string {
  const siteId = validateShareSiteId(record.siteId);
  const updateKey = record.updateKey.trim();
  if (!updateKey) fail(422, 'update_key', 'Missing provider update key.');
  ensurePrivateDir(stateRoot, 'State root');
  const dir = join(stateRoot, 'share-credentials');
  ensurePrivateDir(dir, 'Share credentials directory');
  const handle = `sh_${randomBytes(12).toString('hex')}`;
  const path = join(dir, `${handle}.json`);
  const payload: StoredCredential = {
    v: 1,
    provider: record.provider,
    siteId,
    updateKey,
    createdAt: new Date().toISOString(),
  };
  const fd = openSync(
    path,
    constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeFileSync(fd, JSON.stringify(payload) + '\n');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return handle;
}

export function loadShareCredential(
  stateRoot: string,
  handle: string,
  expected: { provider: string; siteId: string },
): string {
  if (!CREDENTIAL_HANDLE_RE.test(handle)) fail(422, 'credential', 'Malformed share credential handle.');
  if (!checkPrivateDir(stateRoot, 'State root')) fail(404, 'credential', 'Share credential not found.');
  const dir = join(stateRoot, 'share-credentials');
  if (!checkPrivateDir(dir, 'Share credentials directory'))
    fail(404, 'credential', 'Share credential not found.');
  const path = join(dir, `${handle}.json`);
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      fail(404, 'credential', 'Share credential not found.');
    fail(403, 'credential', 'Unable to open share credential securely.');
  }
  let raw: string;
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0) {
      fail(403, 'insecure_state', 'Share credential file is not an owner-only regular file.');
    }
    raw = readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
  let stored: Partial<StoredCredential>;
  try {
    stored = JSON.parse(raw) as Partial<StoredCredential>;
  } catch {
    fail(422, 'credential', 'Share credential file is corrupt.');
  }
  if (
    stored.v !== 1 ||
    stored.provider !== expected.provider ||
    stored.siteId !== expected.siteId ||
    typeof stored.updateKey !== 'string' ||
    !stored.updateKey.trim()
  ) {
    fail(403, 'credential', 'Share credential does not match this provider or site.');
  }
  return stored.updateKey.trim();
}

export function validateShareSiteId(siteId: string): string {
  if (
    siteId === '.' ||
    siteId === '..' ||
    !SITE_ID_RE.test(siteId) ||
    /^https?:\/\//i.test(siteId) ||
    siteId.includes('/')
  )
    fail(422, 'site', 'Supply a bare site ID, not a URL.');
  return siteId;
}

export function resolveShareMode(options: { isPrivate?: boolean; password?: string; isPublic?: boolean }): {
  mode: ShareMode;
  generatedPassword?: string;
} {
  if (options.isPublic && (options.isPrivate || options.password !== undefined))
    fail(422, 'mode', 'Choose either public or password-protected mode, not both.');
  if (options.isPrivate && options.password !== undefined)
    fail(422, 'password', 'Use either --private (generated password) or --password-file, not both.');
  if (options.password !== undefined) {
    const trimmed = options.password.trim();
    if (!trimmed) fail(422, 'password', 'Password cannot be blank.');
    return { mode: { kind: 'private', password: trimmed } };
  }
  if (options.isPrivate) {
    const generated = randomBytes(18).toString('base64url');
    return { mode: { kind: 'private', password: generated }, generatedPassword: generated };
  }
  return { mode: { kind: 'public' } };
}

export function previewShare(input: {
  provider: string;
  action: ShareAction;
  snapshotDigest: string;
  audience: 'public' | 'password' | 'locked-placeholder' | 'preserve';
  rotatePassword?: boolean;
  siteId?: string;
  bytes?: number;
}) {
  const summary = {
    provider: input.provider,
    action: input.action,
    snapshotDigest: input.snapshotDigest,
    audience: input.audience,
    rotatePassword: Boolean(input.rotatePassword),
    ...(input.siteId ? { siteId: input.siteId } : {}),
    ...(input.bytes !== undefined ? { bytes: input.bytes } : {}),
  };
  return {
    ...summary,
    confirmation: digest(canonical(summary)),
    published: false,
  };
}

async function requestJson(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ac.signal, redirect: 'error' });
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, body };
  } catch {
    if (ac.signal.aborted) {
      throw Object.assign(
        new Error('Provider timed out; delivery outcome is unknown. Do not blindly retry creation.'),
        { status: 504, code: 'uncertain_delivery', retryable: false },
      );
    }
    throw Object.assign(
      new Error('Provider response lost. Delivery is unknown. Inspect the provider before retrying.'),
      {
        status: 504,
        code: 'uncertain_delivery',
        retryable: false,
      },
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function executeShare(options: {
  apiUrl: string;
  stateRoot?: string;
  action: ShareAction;
  html?: string;
  snapshotDigest: string;
  mode?: ShareMode;
  generatedPassword?: string;
  siteId?: string;
  token?: string;
  credentialHandle?: string;
  updateKey?: string;
  rotatePassword?: boolean;
  timeoutMs?: number;
}): Promise<ShareResult> {
  const parsed = URL.canParse(options.apiUrl) ? new URL(options.apiUrl) : null;
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol))
    fail(422, 'provider', 'PROOFSHEET_SHARE_API_URL must be an HTTP(S) origin.');
  if (parsed.protocol === 'http:' && !['127.0.0.1', '[::1]', 'localhost'].includes(parsed.hostname))
    fail(422, 'provider', 'Use HTTPS for remote providers.');
  const base = parsed.origin;
  const timeout = options.timeoutMs ?? TIMEOUT_MS;

  if (options.action === 'create') {
    if (!options.html) fail(422, 'html', 'Snapshot HTML is required.');
    if (!options.stateRoot) fail(422, 'state', 'Private state root is required to store site credentials.');
    ensurePrivateDir(options.stateRoot, 'State root');
    ensurePrivateDir(join(options.stateRoot, 'share-credentials'), 'Share credentials directory');
    const mode = options.mode ?? { kind: 'public' };
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    const payload: Record<string, unknown> = {
      html: options.html,
      digest: options.snapshotDigest,
      protection: mode.kind === 'private' ? 'password' : 'public',
      ...(mode.kind === 'private' ? { password: mode.password } : {}),
    };
    const { status, body } = await requestJson(
      `${base}/v1/sites`,
      { method: 'POST', headers, body: JSON.stringify(payload) },
      timeout,
    );
    if (status === 401 || status === 403) fail(status, 'unauthorized', 'Provider rejected credentials.');
    if (status === 422 || status === 400) fail(422, 'provider_rejected', 'Provider rejected snapshot.');
    if (status < 200 || status >= 300)
      fail(504, 'uncertain_delivery', 'Creation outcome unknown. Inspect the provider before retrying.');
    const siteId = typeof body?.siteId === 'string' ? body.siteId : '';
    const url = typeof body?.url === 'string' ? body.url : '';
    const updateKey = typeof body?.updateKey === 'string' ? body.updateKey : '';
    if (!siteId || !url || !updateKey) {
      return {
        action: 'create',
        provider: base,
        siteId: siteId || 'unknown',
        ...(url ? { url } : {}),
        protection: mode.kind === 'private' ? 'password' : 'public',
        status: 'unknown',
        note: 'Provider accepted the request without returning a complete site ID and update key. Inspect the provider before retrying.',
      };
    }
    let credentialHandle: string;
    try {
      credentialHandle = saveShareCredential(options.stateRoot, { provider: base, siteId, updateKey });
    } catch {
      return {
        action: 'create',
        provider: base,
        siteId,
        url,
        protection: mode.kind === 'private' ? 'password' : 'public',
        status: 'unknown',
        note: 'Provider created the site, but the update key could not be stored privately. Inspect the provider before retrying.',
      };
    }
    return {
      action: 'create',
      provider: base,
      siteId,
      url,
      protection: mode.kind === 'private' ? 'password' : 'public',
      status: 'published',
      credentialHandle,
      ...(options.generatedPassword ? { generatedPassword: options.generatedPassword } : {}),
    };
  }

  // Update, protection change, or withdraw all require verified siteId + local credential handle or update key file.
  if (!options.siteId) fail(422, 'site', 'Supply --site ID.');
  const siteId = validateShareSiteId(options.siteId);
  if (options.credentialHandle && options.updateKey)
    fail(422, 'credential', 'Supply either --credential or --update-key-file, not both.');
  const resolvedKey = options.credentialHandle
    ? loadShareCredential(
        options.stateRoot ?? fail(422, 'state', 'Private state root is required for --credential.'),
        options.credentialHandle,
        { provider: base, siteId },
      )
    : options.updateKey?.trim();
  if (!resolvedKey) fail(422, 'update_key', 'Supply --credential HANDLE or --update-key-file FILE.');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${resolvedKey}`,
  };

  if (options.action === 'withdraw') {
    const lockSecret = randomBytes(24).toString('base64url');
    const placeholder =
      '<!doctype html><html lang="en"><meta charset="utf-8"><title>Withdrawn</title><p>This snapshot has been withdrawn.</p></html>';
    const { status, body } = await requestJson(
      `${base}/v1/sites/${encodeURIComponent(siteId)}`,
      {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          html: placeholder,
          protection: 'password',
          password: lockSecret,
          withdrawn: true,
        }),
      },
      timeout,
    );
    if (status === 401 || status === 403) fail(status, 'unauthorized', 'Provider rejected the update key.');
    if (status < 200 || status >= 300) fail(503, 'provider_error', `Provider returned HTTP ${status}.`);
    return {
      action: 'withdraw',
      provider: base,
      siteId,
      ...(typeof body?.url === 'string' ? { url: body.url } : {}),
      protection: 'locked-placeholder',
      status: 'withdrawn',
      note: 'Content replaced with a randomly locked placeholder; provider may retain the site slot rather than deleting it.',
    };
  }

  // replace or changeProtection
  const payload: Record<string, unknown> = {
    ...(options.html ? { html: options.html, digest: options.snapshotDigest } : {}),
    ...(options.mode
      ? {
          protection: options.mode.kind === 'private' ? 'password' : 'public',
          ...(options.mode.kind === 'private' ? { password: options.mode.password } : {}),
        }
      : {}),
    ...(options.rotatePassword ? { rotatePassword: true } : {}),
  };
  const { status, body } = await requestJson(
    `${base}/v1/sites/${encodeURIComponent(siteId)}`,
    { method: 'PUT', headers, body: JSON.stringify(payload) },
    timeout,
  );
  if (status === 401 || status === 403) fail(status, 'unauthorized', 'Provider rejected the update key.');
  if (status === 422 || status === 400) fail(422, 'provider_rejected', 'Provider rejected update.');
  if (status < 200 || status >= 300) fail(503, 'provider_error', `Provider returned HTTP ${status}.`);

  const protection =
    body?.protection === 'password'
      ? 'password'
      : body?.protection === 'public'
        ? 'public'
        : options.mode?.kind === 'private'
          ? 'password'
          : 'public';
  return {
    action: options.action,
    provider: base,
    siteId,
    ...(typeof body?.url === 'string' ? { url: body.url } : {}),
    protection,
    status: 'updated',
    ...(options.generatedPassword ? { generatedPassword: options.generatedPassword } : {}),
  };
}
