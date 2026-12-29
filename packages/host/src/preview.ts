import { parse, serialize, type DefaultTreeAdapterTypes } from 'parse5';
import postcss from 'postcss';
import parser from 'postcss-value-parser';
import { posix } from 'node:path';
import { fail } from '../../contracts/src/index.ts';

const types: Record<string, string> = {
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.ico': 'image/x-icon',
};
const limit = 256 * 1024 * 1024;
export function decode(b: Uint8Array) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    fail(422, 'encoding', 'Expected UTF-8 text.');
  }
}
function resolve(base: string, raw: string) {
  if (/^(?:data:|#)/i.test(raw)) return;
  if (/^(?:[a-z]+:|\/)/i.test(raw)) fail(422, 'external', 'Use local declared preview resources.');
  let value: string;
  try {
    value = decodeURIComponent(raw.split(/[?#]/)[0]);
  } catch {
    fail(422, 'path', 'Invalid URL encoding.');
  }
  if (value.includes('\\') || value.startsWith('/') || !value) fail(422, 'path', 'Invalid resource path.');
  const name = posix.join(posix.dirname(base), value);
  if (name.startsWith('../') || name.split('/').some((p) => p.startsWith('.')))
    fail(422, 'escape', 'Preview resources must stay inside the packet directory.');
  return name;
}
export async function bundle(
  entry: string,
  raw: Buffer,
  read: (name: string) => Promise<Buffer>,
): Promise<Buffer> {
  const doc = parse(decode(raw));
  let changed = false,
    remaining = limit;
  const cache = new Map<string, string>();
  async function encode(base: string, url: string, parents: string[]): Promise<string> {
    const name = resolve(base, url.trim());
    if (!name) return url;
    if (parents.includes(name) || parents.length > 32)
      fail(422, 'cycle', 'Circular or excessively nested preview dependency.');
    let result = cache.get(name);
    if (!result) {
      const type =
        types[posix.extname(name).toLowerCase()] ?? fail(422, 'media', 'Unsupported local resource ' + name);
      let content = await read(name);
      if (type === 'text/css') content = Buffer.from(await css(name, decode(content), [...parents, name]));
      result = 'data:' + type + ';base64,' + content.toString('base64');
      cache.set(name, result);
    }
    changed = true;
    remaining -= result.length;
    if (remaining < 0) fail(413, 'expanded', 'Expanded preview exceeds 256 MiB.');
    return result;
  }
  async function css(base: string, text: string, parents: string[]) {
    let root;
    try {
      root = postcss.parse(text, { from: undefined });
    } catch {
      fail(422, 'css', 'Invalid stylesheet ' + base);
    }
    const fields: (import('postcss').Declaration | import('postcss').AtRule)[] = [];
    root.walkDecls((n) => {
      fields.push(n);
    });
    root.walkAtRules((n) => {
      if (n.name === 'import') fields.push(n);
    });
    for (const n of fields) {
      const tree = parser(n.type === 'decl' ? n.value : n.params);
      const targets: parser.Node[] = [];
      tree.walk((part) => {
        if (part.type === 'function' && part.value.toLowerCase() === 'url') {
          if (part.nodes.length !== 1) fail(422, 'css', 'Unsupported CSS URL.');
          targets.push(part.nodes[0]);
          return false;
        }
      });
      if (n.type === 'atrule' && tree.nodes[0]?.type === 'string') targets.push(tree.nodes[0]);
      for (const node of targets) node.value = await encode(base, node.value, parents);
      if (n.type === 'decl') n.value = tree.toString();
      else n.params = tree.toString();
    }
    return root.toString();
  }
  async function walk(n: DefaultTreeAdapterTypes.Node): Promise<void> {
    if ('tagName' in n) {
      if (n.tagName === 'base') fail(422, 'base', 'Remove the base element and use relative assets.');
      for (const attr of n.attrs) {
        if (
          attr.name === 'src' ||
          attr.name === 'poster' ||
          (attr.name === 'href' && ['link', 'image', 'use'].includes(n.tagName))
        )
          attr.value = await encode(entry, attr.value, [entry]);
        if (attr.name === 'style' && /url\s*\(/i.test(attr.value))
          attr.value = await css(entry, attr.value, [entry]);
        if (attr.name === 'srcset') fail(422, 'srcset', 'Use an individual local source for this preview.');
      }
      if (n.tagName === 'style')
        for (const child of n.childNodes)
          if ('value' in child) child.value = await css(entry, child.value, [entry]);
      if ('content' in n) await walk(n.content);
    }
    if ('childNodes' in n) for (const child of n.childNodes) await walk(child);
  }
  await walk(doc);
  return changed ? Buffer.from(serialize(doc)) : raw;
}
