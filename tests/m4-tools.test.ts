// M4 tools & distribution parity tests: F5.01 background warning, F6.05/F6.07 libraries + icons,
// F7.06/F7.09/F7.11/F7.15/M4c maintenance (remove, backup, restore, update --check, allowedHosts),
// F8.02–F8.11 (-V, 8 playbooks, setup hooks/plugin preview/apply/undo, share fake provider).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { validateLibraryCatalog } from '../packages/contracts/src/index.ts';
import { checkPageBackground, capture } from '../packages/host/src/ingest.ts';
import { catalog, parseIconDirectives } from '../packages/host/src/boards/libraries.ts';
import { startHost } from '../packages/host/src/index.ts';
import { startService } from '../packages/cli/src/service.ts';
import { main as cliMain, settingsFrom, parseCommand } from '../packages/cli/src/main.ts';
import { checkObject } from '../packages/host/src/objects.ts';
import { Store } from '../packages/host/src/store.ts';
import { backupState, restoreBackup, removeReview } from '../packages/host/src/store/maintenance.ts';
import { executeShare } from '../packages/cli/src/share.ts';

function tempDir(t: TestContext, prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function runCli(argv: string[], env: NodeJS.ProcessEnv, cwd: string, stdinText = '') {
  let out = '';
  let err = '';
  const code = await cliMain(argv, {
    env,
    cwd,
    stdout: (s) => (out += s),
    stderr: (s) => (err += s),
    stdin: async () => stdinText,
  });
  return { code, out, err };
}

test('F5.01 missing page background heuristic flags bare HTML only', async (t) => {
  const dir = tempDir(t, 'ps-f501-');
  const bare = join(dir, 'bare.html');
  const painted = join(dir, 'painted.html');
  const linked = join(dir, 'linked.html');
  writeFileSync(bare, '<!doctype html><html><body><p>Hello</p></body></html>');
  writeFileSync(
    painted,
    '<!doctype html><html><style>body{background:#fff}</style><body><p>Hi</p></body></html>',
  );
  writeFileSync(join(dir, 's.css'), 'body{color:#111}');
  writeFileSync(
    linked,
    '<!doctype html><html><link rel="stylesheet" href="s.css"><body><p>Hi</p></body></html>',
  );

  assert.ok(checkPageBackground(readFileSync(bare, 'utf8')));
  assert.equal(checkPageBackground(readFileSync(painted, 'utf8')), null);
  assert.equal(checkPageBackground(readFileSync(linked, 'utf8')), null);
  assert.equal((await capture(bare, dir)).warnings.length, 1);
  assert.equal((await capture(painted, dir)).warnings.length, 0);
  assert.equal((await capture(linked, dir)).warnings.length, 0);
});

test('setup errors keep malformed settings private in both output formats', async (t) => {
  const dir = tempDir(t, 'ps-settings-');
  const path = join(dir, 'vscode-settings.json');
  const settings = '{"token":SECRET}';
  writeFileSync(path, settings);
  for (const flags of [[], ['--json']]) {
    const result = await runCli(
      ['setup', 'plugin', '--target', dir, '--harness', 'vscode', ...flags],
      { PROOFSHEET_HOME: join(dir, 'state') },
      dir,
    );
    assert.notEqual(result.code, 0);
    assert.doesNotMatch(result.out + result.err, /SECRET/);
    assert.equal(readFileSync(path, 'utf8'), settings);
  }
});

test('library catalog stays valid with empty IDs and overlong item names', (t) => {
  const dir = tempDir(t, 'ps-catalog-');
  for (const [id, name] of [
    ['', 'Box'],
    ['long', 'x'.repeat(257)],
    ['valid', '🚀'.repeat(256)],
  ]) {
    writeFileSync(
      join(dir, id + '.excalidrawlib'),
      JSON.stringify({ type: 'excalidrawlib', libraryItems: [{ name, elements: [] }] }),
    );
  }
  const result = validateLibraryCatalog(catalog(dir));
  assert.deepEqual(result.libraries, [{ id: 'valid', count: 1 }]);
  assert.deepEqual(
    result.skipped.map((entry) => entry.file),
    ['.excalidrawlib', 'long.excalidrawlib'],
  );
});

test('F6.05 & F6.07 host serves authorized local libraries and parses icon directives', async (t) => {
  const dir = tempDir(t, 'ps-f6-w-');
  const root = tempDir(t, 'ps-f6-s-');
  mkdirSync(join(root, 'excalidraw-libraries'), { recursive: true, mode: 0o700 });
  writeFileSync(
    join(root, 'excalidraw-libraries', 'oversized-name.excalidrawlib'),
    JSON.stringify({ type: 'excalidrawlib', libraryItems: [{ name: 'x'.repeat(257), elements: [] }] }),
  );
  writeFileSync(
    join(root, 'excalidraw-libraries', 'infra.excalidrawlib'),
    JSON.stringify({
      type: 'excalidrawlib',
      version: 2,
      libraryItems: [
        {
          name: 'Server',
          elements: [{ id: 's1', type: 'rectangle', x: 0, y: 0, width: 20, height: 20 }],
        },
      ],
    }),
  );
  const dirs = parseIconDirectives(
    'flowchart LR\n%% lavish-icon A infra/Server\n%% proofsheet-icon B cloud/DB\nA --> B',
  );
  assert.deepEqual(dirs, [
    { nodeId: 'A', ref: 'infra/Server' },
    { nodeId: 'B', ref: 'cloud/DB' },
  ]);

  const file = join(dir, 'review.json');
  writeFileSync(file, readFileSync('docs/tech/packet.example.json', 'utf8'));
  copyFileSync('docs/parity/fixtures/modal.html', join(dir, 'modal.html'));
  const host = await startHost({ root, port: 0 });
  t.after(() => host.close());

  const { review, url } = await host.invoke('open', { workspace: dir, path: file, watch: false });
  const grant = new URL(url).hash.split('=')[1]!;
  const ses = (await (
    await fetch(`${host.origin}/v1/reviews/${review}/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: host.origin },
      body: JSON.stringify({ grant }),
    })
  ).json()) as { bearer: string };
  assert.equal((await fetch(`${host.origin}/v1/reviews/${review}/libraries`)).status, 401);
  const res = await fetch(`${host.origin}/v1/reviews/${review}/libraries`, {
    headers: { Authorization: `Bearer ${ses.bearer}` },
  });
  assert.equal(res.status, 200);
  const body = validateLibraryCatalog(await res.json());
  assert.deepEqual(body.libraries, [{ id: 'infra', count: 1 }]);
  assert.equal(body.skipped[0]?.file, 'oversized-name.excalidrawlib');
  assert.equal(body.items[0]!.ref, 'infra/Server');
});

test('F7.06 rejects reserved owner label "none" and F7.15 rejects wildcard PROOFSHEET_ALLOWED_HOSTS', async (t) => {
  const dir = tempDir(t, 'ps-f7-w-');
  const root = tempDir(t, 'ps-f7-s-');
  const file = join(dir, 'review.json');
  writeFileSync(file, readFileSync('docs/tech/packet.example.json', 'utf8'));
  copyFileSync('docs/parity/fixtures/modal.html', join(dir, 'modal.html'));

  const values = parseCommand(['server']).values;
  assert.deepEqual(
    settingsFrom(values, { PROOFSHEET_ALLOWED_HOSTS: 'mini.ts.net:4487 extra.local' }).allowedHosts,
    ['mini.ts.net:4487', 'extra.local'],
  );
  assert.throws(() => settingsFrom(values, { PROOFSHEET_ALLOWED_HOSTS: '*' }), { status: 400 });

  const host = await startHost({ root, port: 0, allowedHosts: ['alias.local:9999'] });
  t.after(() => host.close());
  const { review } = await host.invoke('open', { workspace: dir, path: file, watch: false });
  await assert.rejects(host.invoke('claim', { review, owner: 'none' }), { status: 422 });
  await assert.rejects(host.invoke('claim', { review, owner: 'NONE' }), { status: 422 });
});

test('rollback keeps referenced bytes and restore checks manifest against the snapshot', async (t) => {
  const root = tempDir(t, 'ps-maint-');
  const dir = tempDir(t, 'ps-work-');
  const file = join(dir, 'a.html');
  writeFileSync(file, '<p>immutable</p>');
  const source = await capture(file, dir, root);
  const { putObject } = await import('../packages/host/src/objects.ts');
  for (const [key, bytes] of source.bytes) await putObject(root, key, bytes);
  const store = new Store(join(root, 'proofsheet.sqlite'));
  t.after(() => store.close());
  const db = store.database;
  const { review } = store.open(source);
  store.end(review, 1, 1);
  const backup = join(dir, 'backup');
  backupState(db, root, backup);
  const path = join(backup, 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  const dest = join(dir, 'restore');
  const preview = restoreBackup(backup, dest);
  const cli = await runCli(
    ['restore', '--from', backup, '--to', dest, '--json'],
    { PROOFSHEET_HOME: root },
    dir,
  );
  assert.equal(JSON.parse(cli.out).result.confirmation, preview.confirmation);
  writeFileSync(path, JSON.stringify({ ...manifest, objects: {} }));
  assert.throws(() => restoreBackup(backup, dest, { confirm: preview.confirmation }), { code: 'corrupt' });
  assert.ok(!existsSync(dest));
  const confirmation = removeReview(db, root, review).confirmation;
  // Simulate a deferred FK failure at commit after the delete statements succeeded.
  db.run('CREATE TABLE guard(review TEXT REFERENCES reviews DEFERRABLE INITIALLY DEFERRED)');
  db.run('INSERT INTO guard VALUES(?)', review);
  assert.throws(() => removeReview(db, root, review, confirmation));
  assert.equal(store.status(review).review, review);
  for (const [key, bytes] of source.bytes) assert.deepEqual(checkObject(root, key), bytes);
});

test('M4c maintenance: remove preview/guards/object GC, backup + verified restore + rotate-identity, update --check, reopen', async (t) => {
  const dir = tempDir(t, 'ps-m4c-w-');
  const root = tempDir(t, 'ps-m4c-s-');
  const backupDir = join(tempDir(t, 'ps-m4c-bk-'), 'snap');
  const restoreDir = join(tempDir(t, 'ps-m4c-rs-'), 'restored');
  const env = { PROOFSHEET_HOME: root };

  const pkt = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
  const file1 = join(dir, 'r1.json');
  const file2 = join(dir, 'r2.json');
  writeFileSync(file1, JSON.stringify(pkt));
  writeFileSync(file2, JSON.stringify({ ...pkt, key: 'second-review' }));
  copyFileSync('docs/parity/fixtures/modal.html', join(dir, 'modal.html'));

  const svc = await startService({
    root,
    idleTimeoutMs: 0, // F7.11 disabled idle expiry
    startHost: (o) => startHost(o),
  });
  assert.ok(svc);

  const cli = async (...args: string[]) => {
    const r = await runCli([args[0]!, '--json', ...args.slice(1)], env, dir);
    return { code: r.code, body: JSON.parse(r.out || r.err) };
  };

  try {
    const open1 = await cli('open', '--no-open', '--', file1);
    const open2 = await cli('open', '--no-open', '--', file2);
    const r1 = open1.body.result.review as string;

    // Backup while service runs -> consistent SQLite + blobs + manifest.
    const bk = await cli('backup', '--out', backupDir);
    assert.equal(bk.code, 0);
    assert.equal(bk.body.result.objectCount, 1);
    assert.ok(existsSync(join(backupDir, 'manifest.json')));

    // Remove preview works; confirm fails while open.
    const prevOpen = await cli('remove', '--review', r1);
    assert.equal(prevOpen.body.result.removed, false);
    assert.match(prevOpen.body.result.note, /cannot be recalled/i);
    const denyOpen = await cli('remove', '--review', r1, '--confirm', prevOpen.body.result.confirmation);
    assert.equal(denyOpen.code, 4);

    // End r1, then reopen via standalone `reopen`, then end again and remove!
    assert.equal((await cli('end', '--review', r1, '--epoch', '1', '--head', '1')).code, 0);
    const reopened = await cli('reopen', '--', file1);
    assert.equal(reopened.code, 0);
    assert.equal(reopened.body.result.epoch, 2);
    assert.equal((await cli('end', '--review', r1, '--epoch', '2', '--head', '1')).code, 0);

    const prevClosed = await cli('remove', '--review', r1);
    const removed = await cli('remove', '--review', r1, '--confirm', prevClosed.body.result.confirmation);
    assert.equal(removed.code, 0);
    assert.equal(removed.body.result.removed, true);
    // Shared modal.html blob is still referenced by r2, so 0 objects reclaimed!
    assert.equal(removed.body.result.reclaimedObjects, 0);

    // Now end and remove r2 -> shared blob IS reclaimed!
    const r2 = open2.body.result.review as string;
    assert.equal((await cli('end', '--review', r2, '--epoch', '1', '--head', '1')).code, 0);
    const prev2 = await cli('remove', '--review', r2);
    const rem2 = await cli('remove', '--review', r2, '--confirm', prev2.body.result.confirmation);
    assert.equal(rem2.body.result.removed, true);
    assert.equal(rem2.body.result.reclaimedObjects, 1);

    // update --check is read-only and reports telemetry=false; plain update is denied.
    const updCheck = await cli('update', '--check');
    assert.equal(updCheck.code, 0);
    assert.equal(updCheck.body.result.telemetry, false);
    const updDeny = await cli('update');
    assert.equal(updDeny.code, 3);
  } finally {
    await svc.stop();
  }

  // Verify restore preview + apply with identity rotation + tamper rejection!
  const restPrev = restoreBackup(backupDir, restoreDir, { rotateIdentity: true });
  assert.equal(restPrev.valid, true);
  assert.equal(restPrev.restored, false);
  const restored = restoreBackup(backupDir, restoreDir, {
    confirm: restPrev.confirmation,
    rotateIdentity: true,
  });
  assert.equal(restored.restored, true);
  assert.notEqual(restored.serviceId, restPrev.serviceId);

  // Boot a real Store against the restored state root to verify end-to-end rollback integrity!
  const restoredStore = new Store(join(restoreDir, 'proofsheet.sqlite'));
  try {
    assert.equal(restoredStore.database.serviceId, restored.serviceId);
    const listed = restoredStore.list();
    assert.equal(listed.length, 2);
    const manifest = JSON.parse(readFileSync(join(backupDir, 'manifest.json'), 'utf8')) as {
      objects: Record<string, { size: number }>;
    };
    for (const digest of Object.keys(manifest.objects)) {
      assert.ok(checkObject(restoreDir, digest).length > 0);
    }
  } finally {
    restoredStore.close();
  }

  const manifestFile = join(backupDir, 'manifest.json');
  const original = readFileSync(manifestFile, 'utf8');
  for (const change of [{ objects: {} }, { serviceId: 'different' }]) {
    writeFileSync(manifestFile, JSON.stringify({ ...JSON.parse(original), ...change }));
    assert.throws(() => restoreBackup(backupDir, join(restoreDir, 'other')), { code: 'corrupt' });
  }
  writeFileSync(manifestFile, original);
  // Tampering with backup DB must fail closed.
  writeFileSync(join(backupDir, 'proofsheet.sqlite'), 'corrupted');
  assert.throws(() => restoreBackup(backupDir, join(restoreDir, 'other')), { status: 422, code: 'corrupt' });
});

test('F8.02–F8.05: -V, all 8 playbooks, design guide, setup hooks & plugin preview/apply/undo', async (t) => {
  const dir = tempDir(t, 'ps-f8-');
  const home = join(dir, 'no-state');
  const env = { PROOFSHEET_HOME: home };

  // -V returns version without creating state dir.
  const ver = await runCli(['-V'], env, dir);
  assert.equal(ver.code, 0);
  assert.match(ver.out.trim(), /^\d+\.\d+\.\d+/);
  assert.equal(existsSync(home), false);

  // All 8 playbooks + design
  const listRes = await runCli(['playbook', '--json'], env, dir);
  const names = JSON.parse(listRes.out).result as string[];
  assert.deepEqual(names.sort(), [
    'code',
    'comparison',
    'diagram',
    'explanation',
    'input',
    'plan',
    'slides',
    'table',
  ]);
  for (const name of names) {
    const r = await runCli(['playbook', name, '--json'], env, dir);
    assert.equal(r.code, 0);
    assert.match(JSON.parse(r.out).result, new RegExp(`# Playbook: ${name}`));
  }
  const designRes = await runCli(['design', '--json'], env, dir);
  assert.match(JSON.parse(designRes.out).result, /D7/);

  // setup hooks preserves unrelated hooks and supports undo
  const targetDir = join(dir, 'harness-cfg');
  mkdirSync(targetDir, { recursive: true });
  writeFileSync(
    join(targetDir, 'claude-settings.json'),
    JSON.stringify({ hooks: { SessionStart: [{ id: 'unrelated', command: 'echo keep' }] } }),
  );
  const hookPrev = JSON.parse(
    (await runCli(['setup', 'hooks', '--harness', 'claude', '--target', targetDir, '--json'], env, dir)).out,
  ).result;
  assert.equal(hookPrev.applied, false);
  const hookApply = JSON.parse(
    (
      await runCli(
        [
          'setup',
          'hooks',
          '--harness',
          'claude',
          '--target',
          targetDir,
          '--confirm',
          hookPrev.confirmation,
          '--json',
        ],
        env,
        dir,
      )
    ).out,
  ).result;
  assert.equal(hookApply.applied, true);
  const afterApply = JSON.parse(readFileSync(join(targetDir, 'claude-settings.json'), 'utf8'));
  assert.equal(afterApply.hooks.SessionStart.length, 2);

  const undoPrev = JSON.parse(
    (
      await runCli(
        ['setup', 'hooks', '--harness', 'claude', '--target', targetDir, '--undo', '--json'],
        env,
        dir,
      )
    ).out,
  ).result;
  await runCli(
    [
      'setup',
      'hooks',
      '--harness',
      'claude',
      '--target',
      targetDir,
      '--undo',
      '--confirm',
      undoPrev.confirmation,
      '--json',
    ],
    env,
    dir,
  );
  const afterUndo = JSON.parse(readFileSync(join(targetDir, 'claude-settings.json'), 'utf8'));
  assert.deepEqual(afterUndo.hooks.SessionStart, [{ id: 'unrelated', command: 'echo keep' }]);

  writeFileSync(join(targetDir, 'vscode-settings.json'), JSON.stringify({ token: 'unrelated-secret' }));
  // setup plugin preview + apply
  const plugPrev = JSON.parse(
    (await runCli(['setup', 'plugin', '--harness', 'vscode', '--target', targetDir, '--json'], env, dir)).out,
  ).result;
  assert.equal(plugPrev.applied, false);
  assert.ok(!JSON.stringify(plugPrev).includes('unrelated-secret'));
  const plugApply = JSON.parse(
    (
      await runCli(
        [
          'setup',
          'plugin',
          '--harness',
          'vscode',
          '--target',
          targetDir,
          '--confirm',
          plugPrev.confirmation,
          '--json',
        ],
        env,
        dir,
      )
    ).out,
  ).result;
  assert.equal(plugApply.applied, true);
});

test('share binds exact outgoing HTML and preserves site protection by default', async (t) => {
  const dir = tempDir(t, 'ps-snapshot-');
  const env = { PROOFSHEET_HOME: join(dir, 'state'), PROOFSHEET_SHARE_API_URL: 'https://fake.invalid' };
  const file = join(dir, 'page.html');
  writeFileSync(file, '<p>approved</p>');
  const args = ['share', '--json', '--site', 'existing', '--update-key-file', '-'];
  const prev = JSON.parse((await runCli([...args, '--', file], env, dir, 'local-key')).out).result;
  const sent: Record<string, string>[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return Response.json({ siteId: 'existing', protection: 'password' });
  });
  const confirm = [...args, '--confirm', prev.confirmation, '--', file];
  const res = await runCli(confirm, env, dir, 'local-key');
  assert.equal(res.code, 0, res.out);
  assert.equal(sent.length, 1);
  assert.ok(!('protection' in sent[0]!));
  const { digest } = await import('../packages/host/src/ingest.ts');
  assert.equal(digest(sent[0]!.html!), prev.snapshotDigest);
  writeFileSync(file, '<p>modified</p>');
  assert.equal((await runCli(confirm, env, dir, 'local-key')).code, 4);
  assert.equal(sent.length, 1);
});

test('F8.07–F8.11 share adapter: disabled by default, preview/confirm, create/private/replace/unpublish, refusal and timeout', async (t) => {
  const dir = tempDir(t, 'ps-share-');
  const root = join(dir, 'state');
  mkdirSync(root, { mode: 0o700 });
  const file = join(dir, 'review.json');
  writeFileSync(file, readFileSync('docs/tech/packet.example.json', 'utf8'));
  copyFileSync('docs/parity/fixtures/modal.html', join(dir, 'modal.html'));

  // Disabled by default!
  const disabled = await runCli(['share', '--json', '--', file], { PROOFSHEET_HOME: root }, dir);
  assert.equal(disabled.code, 3);

  // Local fake provider server
  const sites = new Map<string, { html: string; protection: string; password?: string; key: string }>();
  let mode: 'ok' | '401' | 'missingKey' | 'hang' = 'ok';
  const srv = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (mode === 'hang') return; // simulate timeout
    if (mode === '401') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'denied' }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/sites') {
      const siteId = 'site-' + (sites.size + 1);
      const key = 'uk-' + siteId;
      sites.set(siteId, { html: body.html, protection: body.protection, password: body.password, key });
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          mode === 'missingKey'
            ? { siteId, url: `https://fake.example/${siteId}` }
            : { siteId, url: `https://fake.example/${siteId}`, updateKey: key },
        ),
      );
      return;
    }
    const m = req.url?.match(/^\/v1\/sites\/([^/]+)$/);
    if (req.method === 'PUT' && m) {
      const id = decodeURIComponent(m[1]!);
      const cur = sites.get(id);
      if (!cur || req.headers.authorization !== `Bearer ${cur.key}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'bad key' }));
        return;
      }
      cur.html = body.html ?? cur.html;
      if (body.protection) cur.protection = body.protection;
      if (body.password) cur.password = body.password;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ siteId: id, url: `https://fake.example/${id}`, protection: cur.protection }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => {
    srv.closeAllConnections();
    srv.close();
  });
  const port = (srv.address() as { port: number }).port;
  const apiUrl = `http://127.0.0.1:${port}`;
  const env = { PROOFSHEET_HOME: root, PROOFSHEET_SHARE_API_URL: apiUrl };

  // Reject conflicting flags before any outgoing request
  const bad = await runCli(['share', '--public', '--private', '--json', '--', file], env, dir);
  assert.equal(bad.code, 2);
  assert.equal(sites.size, 0);

  // Create private (generated password) via preview -> confirm
  const prev = JSON.parse((await runCli(['share', '--private', '--json', '--', file], env, dir)).out).result;
  assert.equal(prev.published, false);
  assert.equal(prev.audience, 'password');
  const createdOut = (
    await runCli(['share', '--private', '--confirm', prev.confirmation, '--json', '--', file], env, dir)
  ).out;
  const created = JSON.parse(createdOut).result;
  assert.equal(created.status, 'published');
  assert.ok(created.generatedPassword);
  assert.match(created.credentialHandle, /^sh_[a-f0-9]{24}$/);
  assert.equal('updateKey' in created, false);
  assert.equal(createdOut.includes('uk-site-1'), false);
  const credStat = lstatSync(join(root, 'share-credentials', `${created.credentialHandle}.json`));
  assert.equal(credStat.mode & 0o077, 0);

  // Cross-site credential handle must fail closed before reaching the provider.
  const wrongSitePrev = JSON.parse(
    (await runCli(['share', '--site', 'other-site', '--json', '--', file], env, dir)).out,
  ).result;
  const wrongSite = await runCli(
    [
      'share',
      '--site',
      'other-site',
      '--credential',
      created.credentialHandle,
      '--confirm',
      wrongSitePrev.confirmation,
      '--json',
      '--',
      file,
    ],
    env,
    dir,
  );
  assert.equal(wrongSite.code, 3);

  // Update via --site + --credential handle (preserving existing password protection by default)
  const updPrev = JSON.parse(
    (await runCli(['share', '--site', created.siteId, '--json', '--', file], env, dir)).out,
  ).result;
  const updated = JSON.parse(
    (
      await runCli(
        [
          'share',
          '--site',
          created.siteId,
          '--credential',
          created.credentialHandle,
          '--confirm',
          updPrev.confirmation,
          '--json',
          '--',
          file,
        ],
        env,
        dir,
      )
    ).out,
  ).result;
  assert.equal(updated.status, 'updated');
  assert.equal(sites.get(created.siteId)?.protection, 'password');
  assert.equal(sites.get(created.siteId)?.password, created.generatedPassword);
  const rotate = [
    'share',
    '--site',
    created.siteId,
    '--rotate-password',
    '--credential',
    created.credentialHandle,
    '--json',
  ];
  const preview = JSON.parse((await runCli([...rotate, '--', file], env, dir)).out).result;
  assert.notEqual(preview.confirmation, updPrev.confirmation);
  const rotated = JSON.parse(
    (await runCli([...rotate, '--confirm', preview.confirmation, '--', file], env, dir)).out,
  ).result;
  assert.ok(rotated.generatedPassword);
  assert.notEqual(rotated.generatedPassword, created.generatedPassword);
  assert.equal(sites.get(created.siteId)?.password, rotated.generatedPassword);

  // Unpublish rejects source/password flags, then withdraws with locked placeholder
  const badUnpub = await runCli(
    ['share', '--unpublish', '--site', created.siteId, '--private', '--json'],
    env,
    dir,
  );
  assert.equal(badUnpub.code, 2);
  const unpubPrev = JSON.parse(
    (await runCli(['share', '--unpublish', '--site', created.siteId, '--json'], env, dir)).out,
  ).result;
  const withdrawn = JSON.parse(
    (
      await runCli(
        [
          'share',
          '--unpublish',
          '--site',
          created.siteId,
          '--credential',
          created.credentialHandle,
          '--confirm',
          unpubPrev.confirmation,
          '--json',
        ],
        env,
        dir,
      )
    ).out,
  ).result;
  assert.equal(withdrawn.status, 'withdrawn');
  assert.equal(withdrawn.protection, 'locked-placeholder');

  // F8.11: missing updateKey -> unknown; 401 -> failure; timeout -> 504 uncertain_delivery without retry
  mode = 'missingKey';
  const missing = await executeShare({
    apiUrl,
    stateRoot: root,
    action: 'create',
    html: '<p>x</p>',
    snapshotDigest: 'a'.repeat(64),
  });
  assert.equal(missing.status, 'unknown');

  mode = '401';
  await assert.rejects(
    executeShare({
      apiUrl,
      stateRoot: root,
      action: 'create',
      html: '<p>x</p>',
      snapshotDigest: 'a'.repeat(64),
    }),
    { status: 401 },
  );

  mode = 'hang';
  await assert.rejects(
    executeShare({
      apiUrl,
      stateRoot: root,
      action: 'create',
      html: '<p>x</p>',
      snapshotDigest: 'a'.repeat(64),
      timeoutMs: 120,
    }),
    { status: 504, code: 'uncertain_delivery' },
  );
});
