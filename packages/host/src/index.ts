import { createServer } from 'node:http';
import { once } from 'node:events';
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { watch, type FSWatcher } from 'node:fs';
import { dirname } from 'node:path';
import { fail } from '../../contracts/src/index.ts';
import { writer } from './channel.ts';
import { putObject } from './objects.ts';
import { capture, locator } from './ingest.ts';
import { transport } from './transport.ts';
import type { PickupConfig } from './pickup/exec.ts';

type Args = Record<string, unknown>;
export async function startHost(opts: {
  root: string;
  port: number;
  publicOrigin?: string;
  allowedHosts?: string[];
  pickup?: PickupConfig;
}) {
  const root = await realpath(opts.root);
  const web = fileURLToPath(
    new URL(import.meta.url.includes('/dist/host/') ? '../../web/' : '../../../dist/web/', import.meta.url),
  );
  const db = await writer(root, opts.pickup);
  const local = (op: string, a: Args = {}) => db.send('local', op, a);
  let origin = '';
  const active = new Map<
    string,
    {
      files: string[];
      watchDir?: string;
      source: { path: string; workspace: string };
      base: number;
      watchers: FSWatcher[];
      timer?: NodeJS.Timeout;
    }
  >();
  let shutting = false;
  const IGNORED_WATCH = /(^|\/)(\.git|node_modules|dist|build|\.lavish-axi|\.proofsheet)(\/|$)|(^|\/)\./;
  async function url(args: Args) {
    const { review, grant } = await local('link', { ...args, origin });
    return { review, url: origin + '/r/' + review + '#grant=' + grant };
  }
  const refreshes = new Map<string, Promise<void>>();
  const pending = new Set<Promise<void>>();
  function track(review: string, task: Promise<void>) {
    refreshes.set(review, task);
    pending.add(task);
    void task.finally(() => {
      if (refreshes.get(review) === task) refreshes.delete(review);
      pending.delete(task);
    });
  }
  function schedule(r: string) {
    const w = active.get(r);
    if (!w || shutting) return;
    clearTimeout(w.timer);
    void local('status', { review: r })
      .then((st: { count?: number }) => {
        const delayMs = (st?.count ?? 0) > 0 ? 900 : 100;
        clearTimeout(w.timer);
        w.timer = setTimeout(() => {
          if (!w.watchers.length || refreshes.has(r)) return;
          const task = publish({ ...w.source, base: w.base, watch: true }, r)
            .then(() => {
              http.hint(r);
            })
            .catch(() => {
              // The review may have moved to another file while this one was being read.
              if (active.get(r) === w) http.hint(r, 'invalid-source');
            });
          track(r, task);
        }, delayMs);
      })
      .catch(() => {});
  }
  function stopWatch(review: string) {
    const w = active.get(review);
    if (!w) return;
    active.delete(review);
    clearTimeout(w.timer);
    for (const watcher of w.watchers) watcher.close();
    w.watchers = [];
  }
  function awaken(review: string) {
    if (shutting || active.has(review) || refreshes.has(review)) return;
    const task = local('source', { review })
      .then(async (source) => {
        if (!source || !http.browsers(review) || shutting) return;
        const result = await publish(source, review);
        if (result.revision !== source.base) http.hint(review);
      })
      .catch(() => {
        if (refreshes.get(review) === task) http.hint(review, 'invalid-source');
      });
    track(review, task);
  }
  function attach(review: string) {
    const w = active.get(review);
    if (!w || w.watchers.length || shutting) return;
    if (w.watchDir) {
      try {
        const watcher = watch(w.watchDir, { recursive: true }, (_ev, filename) => {
          if (typeof filename === 'string' && IGNORED_WATCH.test(filename.replaceAll('\\', '/'))) return;
          schedule(review);
        });
        watcher.on('error', () => {
          watcher.close();
          if (active.get(review) === w) http.hint(review, 'invalid-source');
        });
        w.watchers.push(watcher);
      } catch {
        http.hint(review, 'invalid-source');
      }
      return;
    }
    for (const path of w.files) {
      try {
        const watcher = watch(path, () => schedule(review));
        watcher.on('error', () => {
          watcher.close();
          if (active.get(review) === w) http.hint(review, 'invalid-source');
        });
        w.watchers.push(watcher);
      } catch {
        http.hint(review, 'invalid-source');
      }
    }
  }
  const http = transport({
    db,
    root,
    web,
    origin: () => origin,
    allowedHosts: opts.allowedHosts,
    onAttach: awaken,
    onDetach: stopWatch,
  });
  const server = createServer(
    { maxHeaderSize: 16384, requestTimeout: 30000, headersTimeout: 10000 },
    http.handle,
  );
  try {
    server.listen(opts.port, '127.0.0.1');
    await once(server, 'listening');
    const bound = server.address();
    if (!bound || typeof bound === 'string') throw Error('Missing port.');
    origin = opts.publicOrigin ?? 'http://127.0.0.1:' + bound.port;
    const u = new URL(origin);
    if (u.origin !== origin || (opts.publicOrigin && u.protocol !== 'https:'))
      fail(422, 'origin', 'Expected exact HTTPS origin.');
    async function invoke(op: string, a: Args) {
      if (shutting) fail(503, 'stopping', 'Service is closing.');
      if (op === 'open') return publish(a);
      if (
        ![
          'list',
          'status',
          'link',
          'claim',
          'renew',
          'release',
          'resume',
          'ack',
          'reply',
          'end',
          'unbind',
          'pickup',
          'remove',
          'backup',
        ].includes(op)
      )
        fail(400, 'command', 'Unsupported IPC command.');
      const input =
        typeof a.path === 'string' ? { ...a, ...(await locator(a.path, String(a.workspace))) } : a;
      if (op === 'link') return url(input);
      const result = await local(op, input);
      const id = result?.review ?? input.review;
      if (id && ['claim', 'release', 'ack', 'reply', 'end'].includes(op)) http.hint(id);
      if (id && ['status', 'resume'].includes(op)) return { ...result, browsers: http.browsers(id) };
      return result;
    }
    return {
      port: bound.port,
      origin,
      invoke,
      idle: async () => http.idle() && ((await local('idle')) as boolean),
      close: async () => {
        shutting = true;
        for (const review of active.keys()) stopWatch(review);
        http.close();
        const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
        server.closeAllConnections();
        await stopped;
        await Promise.allSettled(pending);
        await db.close();
      },
    };
  } catch (error) {
    http.close();
    server.close();
    await db.close();
    throw error;
  }
  async function publish(a: Args, watchedReview?: string) {
    const automatic = watchedReview !== undefined;
    if (a.bindSource && !a.bindOptional && !opts.pickup)
      fail(403, 'unverified', 'Live source binding is disabled. Use Copy resume message.');
    if (typeof a.path !== 'string' || typeof a.workspace !== 'string')
      fail(422, 'path', 'Source and workspace required.');
    const { path, workspace, verify, bytes, files, watchRoot, warnings, packet, blobs, digest } =
      await capture(a.path, a.workspace, root);
    const publication = {
      workspace,
      path,
      packet,
      blobs,
      digest,
      base: a.base,
      lease: a.lease,
      reopen: a.reopen,
      review: a.review,
      fresh: a.fresh,
      automatic,
      watchedReview,
      watch: a.watch,
    };
    if (bytes.size) await local('checkPublication', publication);
    for (const [hash, content] of bytes) await putObject(root, hash, content);
    await verify();
    const result = await local('open', publication);
    const review = result.review;
    // The earlier file no longer feeds this review.
    if (result.moved) refreshes.delete(review);
    stopWatch(review);
    if (http.browsers(review)) {
      const current = await local('source', { review });
      if (
        current?.path === path &&
        current.workspace === workspace &&
        current.base === result.revision &&
        http.browsers(review)
      ) {
        active.set(review, {
          source: { path, workspace },
          files: [...files.keys()].filter((p) => p !== workspace),
          ...(watchRoot ? { watchDir: dirname(path) } : {}),
          base: result.revision,
          watchers: [],
        });
        attach(review);
      }
    }
    let recontact: unknown;
    let pickupSkipped: { code: string; message: string } | undefined;
    if (a.bindSource && opts.pickup) {
      try {
        recontact = await local('bindSource', {
          review,
          only: a.bindSource,
          caller: a.caller ?? {},
          move: result.moved === true,
          workspace,
          path,
        });
      } catch (error) {
        const { status, code, message } = error as { status?: number; code?: string; message?: string };
        if ((!result.moved && !a.bindOptional) || ![403, 409, 410, 422].includes(status ?? 0)) throw error;
        // The review is saved and any earlier binding stays. Say that this caller was not linked.
        pickupSkipped = { code: code ?? 'source', message: message ?? 'No chat was linked.' };
      }
    } else if (result.moved && opts.pickup) {
      const kept = (await local('contact', { review })) as { targetLabel?: string };
      if (kept.targetLabel)
        pickupSkipped = {
          code: 'caller',
          message: `This chat could not be identified, so feedback still goes to “${kept.targetLabel}”.`,
        };
    }
    if (!automatic) http.hint(review);
    return {
      ...result,
      ...(warnings.length ? { warnings } : {}),
      ...(recontact ? { recontact } : {}),
      ...(pickupSkipped ? { pickupSkipped } : {}),
      ...(automatic || a.grant === false ? { url: origin + '/r/' + review } : await url({ review })),
    };
  }
}
