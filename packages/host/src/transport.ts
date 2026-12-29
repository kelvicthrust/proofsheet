import type { IncomingMessage as Request, ServerResponse as Response } from 'node:http';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fail, parseStrict } from '../../contracts/src/index.ts';
import type { Writer } from './channel.ts';
import { decode } from './preview.ts';
import { digest } from './ingest.ts';
import { checkObject, putObject } from './objects.ts';

const MiB = 1024 * 1024;
async function body(req: Request, limit: number) {
  if (Number(req.headers['content-length']) > limit) fail(413, 'oversize', 'Request exceeds limit.');
  let total = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) fail(413, 'oversize', 'Request exceeds limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function number(search: URLSearchParams, k: string) {
  const value = search.get(k);
  if (value === null) return;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    fail(400, 'query', 'Expected a number for ' + k);
  return Number(value);
}
function json(res: Response, value: unknown, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}
function problem(res: Response, e: any) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const known = Number.isInteger(e?.status) && e.status >= 400 && e.status <= 599;
  json(
    res,
    known
      ? {
          code: e.code,
          message: e.message,
          retryable: e.status >= 500 || e.status === 429,
          at: e.at,
          current: e.current,
          blockers: e.blockers,
          ...(e.retryAfterMs !== undefined ? { retryAfterMs: e.retryAfterMs } : {}),
        }
      : { code: 'service', message: 'Unable to serve this request.', retryable: true },
    known ? e.status : 503,
  );
}
type Config = {
  db: Writer;
  root: string;
  web: string;
  origin: () => string;
  allowedHosts?: string[];
  onAttach: (r: string) => void;
  onDetach: (r: string) => void;
};
type Peer = { renew: (bearer: string) => void; response: Response; close: () => void };
export function transport(c: Config) {
  const peers = new Map<string, Set<Peer>>();
  const attempts = new Map<string, { since: number; n: number }>();
  function throttle(key: string, max: number) {
    const now = Date.now();
    if (attempts.size >= 2000)
      for (const [id, v] of attempts) if (now - v.since >= 60000) attempts.delete(id);
    if (attempts.size >= 2000 && !attempts.has(key)) fail(429, 'rate', 'Wait before retrying.');
    let count = attempts.get(key);
    if (!count || now - count.since >= 60000) {
      count = { since: now, n: 0 };
      attempts.set(key, count);
    }
    if (++count.n > max) fail(429, 'rate', 'Wait before retrying.');
  }
  function hint(review: string, kind = 'changed') {
    for (const { response } of peers.get(review) ?? [])
      response.write('event: ' + kind + '\ndata: ' + JSON.stringify({ review }) + '\n\n');
  }
  function browsers(r: string) {
    return peers.get(r)?.size ?? 0;
  }
  async function respond(req: Request, res: Response) {
    const origin = c.origin(),
      expected = new URL(origin);
    const h = req.headers,
      method = req.method,
      write = method === 'POST' || method === 'PUT';
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    const allowedHosts = new Set([expected.host, ...(c.allowedHosts ?? [])]);
    const hostOk = typeof h.host === 'string' && allowedHosts.has(h.host);
    const fwdHostOk = !h['x-forwarded-host'] || allowedHosts.has(String(h['x-forwarded-host']));
    if (
      !hostOk ||
      (h.origin !== undefined && h.origin !== origin) ||
      (write && h.origin !== origin) ||
      !fwdHostOk ||
      (h['x-forwarded-proto'] && h['x-forwarded-proto'] !== expected.protocol.slice(0, -1))
    )
      fail(403, 'origin', 'Unrecognized origin.');
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) fail(400, 'url', 'Invalid path.');
    const u = new URL(req.url, origin),
      path = u.pathname;
    if (
      method === 'GET' &&
      (/^\/r\/[\w.-]+$/.test(path) || /^\/assets\/[a-z0-9_.-]+\.(?:css|js|woff2)$/i.test(path))
    ) {
      const page = path.startsWith('/r/');
      const data = await readFile(join(c.web, page ? 'index.html' : path.slice(1)));
      res.setHeader(
        'Content-Type',
        page
          ? 'text/html; charset=utf-8'
          : path.endsWith('.js')
            ? 'text/javascript'
            : path.endsWith('.woff2')
              ? 'font/woff2'
              : 'text/css',
      );
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; frame-src 'self' blob:; script-src 'self' 'unsafe-inline' data:; style-src 'self' 'unsafe-inline' data:; img-src 'self' blob: data:; connect-src 'self'; font-src 'self' data:; form-action 'none'",
      );
      res.end(data);
      return;
    }
    if (method === 'GET' && /^\/excalidraw\/fonts\/[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+\.woff2$/.test(path)) {
      res.setHeader('Content-Type', 'font/woff2');
      res.end(await readFile(join(c.web, path)));
      return;
    }
    const match = path.match(
      /^\/v1\/reviews\/([A-Za-z0-9._-]{1,96})\/([a-z]+)(?:\/([A-Za-z0-9._-]{1,96}))?$/,
    );
    if (!match) fail(404, 'route', 'Not found.');
    const [, review, action, key] = match;
    const op = (
      {
        'POST exchange': 'exchange',
        'GET state': 'state',
        'GET events': 'events',
        'GET transcript': 'transcript',
        'POST batches': 'batches',
        'GET receipts': 'receipt',
        'POST decisions': 'decisions',
        'GET blobs': 'blob',
        'PUT blobs': 'upload',
        'POST diagnostics': 'diagnostics',
        'POST reconnect': 'reconnect',
        'GET boards': 'loadBoard',
        'PUT boards': 'saveBoard',
        'GET libraries': 'libraries',
      } as Record<string, string>
    )[method + ' ' + action];
    if (!op || ['receipt', 'blob', 'upload', 'loadBoard', 'saveBoard'].includes(op) !== Boolean(key))
      fail(404, 'route', 'Unknown endpoint.');
    const args = {
      review,
      origin,
      key,
      write,
      bearer: h.authorization?.match(/^Bearer ([a-zA-Z0-9_-]+)$/)?.[1] ?? '',
      token: h['x-proofsheet-request'],
    };
    const call = (name: string, extra: object = {}) => c.db.send('http', name, { ...args, ...extra });
    if (op === 'exchange') throttle('pair', 60);
    if (write && op !== 'exchange') await call('guard');
    if (op === 'upload') {
      throttle('image:' + review, 30);
      const bytes = await body(req, 10 * MiB);
      const sharp = (await import('sharp')).default;
      const input = sharp(bytes, { limitInputPixels: 40_000_000, failOn: 'error' });
      const info = await input.metadata().catch(() => fail(422, 'image', 'Invalid image.'));
      const type = 'image/' + info.format;
      if (
        !['image/png', 'image/webp', 'image/jpeg'].includes(type) ||
        type !== h['content-type'] ||
        !info.width ||
        !info.height ||
        (info.pages && info.pages > 1)
      )
        fail(422, 'image', 'Upload one PNG, JPEG or WebP image.');
      await input.stats().catch(() => fail(422, 'image', 'Invalid image pixels.'));
      await putObject(c.root, key, bytes);
      return json(res, await call(op, { type, width: info.width, height: info.height, size: bytes.length }));
    }
    if (write) {
      if (h['content-type']?.split(';')[0].trim() !== 'application/json') fail(415, 'type', 'Send JSON.');
      const value = parseStrict(
        decode(await body(req, op === 'exchange' ? 2048 : op === 'saveBoard' ? 20 * MiB : 2 * MiB)),
      );
      if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'body', 'Expected object.');
      if (op === 'exchange' && Object.keys(value).join(',') !== 'grant')
        fail(400, 'grant', 'Supply a grant only.');
      const result = await call(op, { body: value });
      json(res, result);
      if (op !== 'exchange') hint(review);
      return;
    }
    if (op === 'blob') {
      await call(op);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment');
      return res.end(checkObject(c.root, key));
    }
    const q = u.searchParams,
      after = number(q, 'after');
    if (op === 'events') {
      const status = await call('guard');
      if (after !== undefined && after > status.cursor) fail(410, 'cursor', 'Refresh this review.');
      if (res.destroyed) return;
      const group = peers.get(review) ?? new Set<Peer>();
      if (group.size >= 20) fail(429, 'streams', 'Too many open review streams.');
      peers.set(review, group);
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
      res.write(': connected\n\n');
      const beat = setInterval(() => {
        void call('guard').then(
          () => {
            if (group.has(peer)) res.write(': alive\n\n');
          },
          () => {
            if (group.has(peer)) close();
          },
        );
      }, 30000);
      let expiry: NodeJS.Timeout;
      const renew = (bearer: string) => {
        if (bearer !== args.bearer) return;
        clearTimeout(expiry);
        expiry = setTimeout(close, 90000);
      };
      const peer: Peer = { response: res, renew, close };
      group.add(peer);
      renew(args.bearer);
      res.once('close', detach);
      function close() {
        detach();
        res.end();
      }
      function detach() {
        if (!group.delete(peer)) return;
        clearTimeout(expiry);
        clearInterval(beat);
        if (group.size === 0) {
          peers.delete(review);
          c.onDetach(review);
        }
      }
      c.onAttach(review);
      if ((after ?? 0) !== status.cursor) hint(review);
      return;
    }
    const result = await call(op, {
      revision: number(q, 'revision'),
      after,
      limit: number(q, 'limit'),
      through: number(q, 'through'),
    });
    if (op === 'state') {
      for (const peer of peers.get(review) ?? []) peer.renew(args.bearer);
      result.presence.browsers = browsers(review);
      const tag =
        '"' +
        digest(
          JSON.stringify([
            createHash('sha256').update(args.bearer).digest('hex'),
            result.epoch,
            result.revision,
            result.cursor,
            result.recontact,
            result.presence.listener,
            result.presence.browsers,
          ]),
        ) +
        '"';
      res.setHeader('ETag', tag);
      if (h['if-none-match'] === tag) {
        res.writeHead(304);
        res.end();
        return;
      }
    }
    json(res, result);
  }
  return {
    hint,
    browsers,
    idle: () => peers.size === 0,
    close() {
      for (const group of peers.values()) for (const peer of group) peer.close();
    },
    handle(req: Request, res: Response) {
      void respond(req, res).catch((e) => problem(res, e));
    },
  };
}
