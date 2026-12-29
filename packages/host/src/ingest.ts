import { parse } from 'parse5';
import { constants } from 'node:fs';
import { open, lstat, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, resolve, relative, basename, isAbsolute, sep } from 'node:path';
import { canonical, fail, parseStrict, validatePacket, type Packet } from '../../contracts/src/index.ts';
import { bundle, decode } from './preview.ts';

export const digest = (body: string | Uint8Array) => createHash('sha256').update(body).digest('hex');
const MiB = 1024 * 1024;
export function within(root: string, path: string) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}
const fingerprint = async (p: string) => {
  const st = await lstat(p, { bigint: true });
  if (st.isSymbolicLink()) fail(422, 'symlink', 'Symbolic links cannot be reviewed.');
  return st.isDirectory() ? [st.dev, st.ino].join(':') : [st.dev, st.ino, st.size, st.ctimeNs].join(':');
};
export async function locator(path: string, workspace: string) {
  if (!isAbsolute(path) || !isAbsolute(workspace) || !within(workspace, path))
    fail(422, 'workspace', 'Choose a source inside the workspace.');
  const root = await realpath(workspace);
  if (!(await lstat(root)).isDirectory()) fail(422, 'workspace', 'Workspace must be a directory.');
  return { workspace: root, path: resolve(root, relative(workspace, path)) };
}
export function checkPageBackground(html: string): string | null {
  const hasStyleLink = /<link\b[^>]*\brel=["']?stylesheet\b/i.test(html);
  const hasRootBg =
    /(?:html|body|:root)\s*\{[^}]*\bbackground(?:-color)?\s*:/i.test(html) ||
    /<(?:html|body)\b[^>]*\bstyle=["'][^"']*\bbackground(?:-color)?\s*:/i.test(html);
  if (hasRootBg || hasStyleLink) return null;
  return 'Source HTML does not declare a root/body background or stylesheet link; verify contrast and page paint.';
}

export async function capture(source: string, base: string, privateRoot?: string) {
  const { workspace, path } = await locator(source, base);
  const files = new Map<string, string>(),
    loaded = new Map<string, Buffer>();
  let left = 256 * MiB;
  async function verify() {
    for (const [p, stamp] of files)
      if (stamp !== (await fingerprint(p))) fail(409, 'changed', 'Source changed while reading. Retry.');
  }
  async function read(target: string, limit = left) {
    if (loaded.has(target)) return loaded.get(target)!;
    if (!within(workspace, target) || (privateRoot && within(privateRoot, target)))
      fail(422, 'escape', 'Source is outside the allowed files.');
    let here = workspace;
    const parts = relative(workspace, target).split(sep);
    if (
      parts.some(
        (n) => !n || n.startsWith('.') || /^(id_rsa|id_ed25519|credentials|.*\.(?:pem|key|p12))$/i.test(n),
      )
    )
      fail(422, 'private', 'Refusing a hidden or private resource.');
    for (const name of ['', ...parts]) {
      here = resolve(here, name);
      const stamp = await fingerprint(here);
      if (files.has(here) && files.get(here) !== stamp)
        fail(409, 'changed', 'Source changed during capture.');
      files.set(here, stamp);
    }
    const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = await handle.stat({ bigint: true });
      if (
        !st.isFile() ||
        st.nlink !== 1n ||
        [st.dev, st.ino, st.size, st.ctimeNs].join(':') !== files.get(target) ||
        (await realpath(target)) !== target
      )
        fail(422, 'source', 'Expected an unchanged regular file with one link.');
      if (st.size > BigInt(Math.min(left, limit))) fail(413, 'limit', 'Packet or resource is too large.');
      const buf = Buffer.alloc(Number(st.size));
      let at = 0;
      while (at < buf.length) {
        const n = (await handle.read(buf, at, buf.length - at, at)).bytesRead;
        if (!n) fail(409, 'changed', 'Source truncated during capture.');
        at += n;
      }
      if ((await fingerprint(target)) !== files.get(target))
        fail(409, 'changed', 'Source changed during capture.');
      left -= buf.length;
      loaded.set(target, buf);
      return buf;
    } finally {
      await handle.close();
    }
  }
  const raw = await read(path, 8 * MiB),
    legacy = /\.html?$/i.test(path);
  const rawText = legacy ? decode(raw) : '';
  const watchRoot =
    legacy &&
    parse(rawText).childNodes.some((root) => {
      if (!('tagName' in root) || root.tagName !== 'html') return false;
      if (root.attrs.some((a) => /^data-(lavish|proofsheet)-live-reload-root$/.test(a.name))) return true;
      return root.childNodes.some(
        (head) =>
          'tagName' in head &&
          head.tagName === 'head' &&
          head.childNodes.some(
            (meta) =>
              'tagName' in meta &&
              meta.tagName === 'meta' &&
              meta.attrs.some(
                (a) => a.name === 'name' && /^(lavish|proofsheet)-live-reload$/i.test(a.value),
              ) &&
              meta.attrs.some((a) => a.name === 'content' && a.value.toLowerCase() === 'root'),
          ),
      );
    });
  const packet: Packet = legacy
    ? validatePacket({
        schemaVersion: 1,
        key: 'legacy',
        project: basename(workspace),
        title: basename(path),
        summary: 'Interactive review',
        outcome: 'Inspect the preview and annotate feedback.',
        changes: [],
        sources: [],
        assets: [{ id: 'html', path: basename(path), mediaType: 'text/html' }],
        questions: [],
        documents: [
          {
            id: 'review',
            title: basename(path),
            sources: [],
            blocks: [{ kind: 'preview', id: 'preview', asset: 'html', title: basename(path), resources: [] }],
          },
        ],
      })
    : validatePacket(parseStrict(decode(raw)));
  const blobs: Record<string, string> = Object.create(null),
    bytes = new Map<string, Buffer>();
  let expanded = 256 * MiB;
  for (const asset of packet.assets) {
    let content = await read(resolve(dirname(path), asset.path));
    const entries = packet.documents
      .flatMap((d) => d.blocks)
      .filter((b) => b.kind === 'preview' && b.asset === asset.id);
    if (entries.length) {
      const entry = entries[0];
      if (entry.kind !== 'preview' || asset.mediaType !== 'text/html')
        fail(422, 'type', 'Expected text/html preview entry.');
      const resources = packet.assets.filter((a) => entry.resources.includes(a.id));
      if (entries.some((b) => b.kind === 'preview' && canonical(b.resources) !== canonical(entry.resources)))
        fail(422, 'resources', 'A preview entry must have one dependency set.');
      content = await bundle(asset.path, content, (name) => {
        if (!legacy && !resources.some((a) => a.path === name))
          fail(422, 'undeclared', 'Missing preview declaration for ' + name);
        return read(resolve(dirname(path), name));
      });
    }
    expanded -= content.length;
    if (expanded < 0) fail(413, 'limit', 'Expanded revision exceeds the limit.');
    const hash = digest(content);
    blobs[asset.id] = hash;
    bytes.set(hash, content);
  }
  await verify();
  const bgWarning = legacy ? checkPageBackground(rawText) : null;
  const warnings = bgWarning ? [bgWarning] : [];
  return {
    workspace,
    path,
    packet,
    blobs,
    bytes,
    files,
    watchRoot,
    warnings,
    verify,
    digest: digest(canonical({ packet, blobs })),
  };
}
export async function inspectPacket(path: string, workspace: string) {
  const result = await capture(path, workspace);
  return { key: result.packet.key, digest: result.digest, warnings: result.warnings };
}
