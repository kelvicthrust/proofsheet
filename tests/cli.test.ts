// CLI and service tests. The host is faked; the lock, socket and files are real
// and live under a disposable state root.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { exchange, findService, stopService } from '../packages/cli/src/client.ts';
import { locateSource, main, parseCommand, settingsFrom } from '../packages/cli/src/main.ts';
import { encodeFrame, FrameDecoder, MAX_FRAME } from '../packages/cli/src/protocol.ts';
import { startService, type Host, type StartHost } from '../packages/cli/src/service.ts';
import { readManifest } from '../packages/cli/src/state.ts';

const ENTRY = fileURLToPath(new URL('../packages/cli/src/index.ts', import.meta.url));

type Invocation = { command: string; args: Record<string, unknown> };
type Answer = (command: string, args: Record<string, unknown>) => unknown;

/** A disposable state root. Deferred work runs newest first, before removal. */
async function temporaryRoot(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'ps-'));
  const cleanups: (() => unknown)[] = [];
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    await rm(directory, { recursive: true, force: true });
  });
  const defer = (cleanup: () => unknown) => void cleanups.push(cleanup);
  return { directory, root: join(directory, 'state'), defer };
}

/** A host that binds nothing and reports the port it was asked to use. */
function fakeHost(answer: Answer = () => ({}), log: Invocation[] = []): StartHost {
  return async ({ port, publicOrigin }) => ({
    port: port || 45_678,
    origin: publicOrigin ?? `http://127.0.0.1:${port || 45_678}`,
    invoke: async (command, args) => {
      log.push({ command, args });
      return answer(command, args);
    },
    close: async () => {},
    idle: async () => false,
  });
}

async function running(t: TestContext, answer?: Answer, extraEnv: Record<string, string> = {}) {
  const { root, defer } = await temporaryRoot(t);
  const log: Invocation[] = [];
  const service = await startService({
    root,
    startHost: fakeHost(answer, log),
    idleTimeoutMs: 60_000,
  });
  assert.ok(service);
  defer(() => service.stop());
  const cli = async (...argv: string[]) => {
    let out = '';
    const status = await main([...argv, ...(argv.includes('--') ? [] : ['--json'])], {
      env: { PROOFSHEET_HOME: root, ...extraEnv },
      cwd: root,
      stdout: (text) => (out += text),
      stderr: () => {},
      stdin: async () => '',
    });
    return { status, out, body: JSON.parse(out) };
  };
  return { root, log, service, cli };
}

test('frames survive arbitrary chunking and reject oversized lengths', () => {
  const bytes = Buffer.concat([encodeFrame({ a: 'é' }), encodeFrame([2])]);
  const decoder = new FrameDecoder();
  const seen = [...bytes].flatMap((byte) => decoder.push(Buffer.from([byte])));
  assert.deepEqual(seen, [{ a: 'é' }, [2]]);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(MAX_FRAME + 1);
  assert.throws(() => new FrameDecoder().push(header), { status: 413 });
});

test('arguments keep spaces and treat everything after -- literally', () => {
  assert.equal(parseCommand(['open', '--', '--json']).source, '--json');
  assert.equal(parseCommand(['open', '--', 'a dir/my plan.html']).source, 'a dir/my plan.html');
  assert.equal(parseCommand(['review.html']).command, 'open');
  assert.equal(parseCommand(['--', 'status']).command, 'open');
  assert.equal(parseCommand([]).command, 'list');
  assert.throws(() => parseCommand(['bogus']), { status: 400 });
  assert.throws(() => parseCommand(['ack', '--takeover']), { status: 400 });
  assert.throws(() => parseCommand(['open', '--', 'a.html', 'b.html']), { status: 400 });
});

test('a source keeps its path inside the physical workspace', async (t) => {
  const { directory } = await temporaryRoot(t);
  const alias = join(directory, 'alias');
  await symlink(directory, alias);
  const located = await locateSource(join(alias, 'a dir/plan.html'), alias, tmpdir());
  assert.equal(located.workspace, await realpath(directory));
  assert.equal(located.path, join(located.workspace, 'a dir/plan.html'));
});

test('only a bare https public origin is accepted', () => {
  const values = parseCommand(['link']).values;
  assert.deepEqual(settingsFrom(values, { PROOFSHEET_PUBLIC_URL: 'https://mini.example.ts.net:8443/' }), {
    publicOrigin: 'https://mini.example.ts.net:8443',
  });
  for (const url of ['http://host', 'https://u@host', 'https://host/path', 'nonsense']) {
    assert.throws(() => settingsFrom(values, { PROOFSHEET_PUBLIC_URL: url }), { status: 400 });
  }
  assert.throws(() => settingsFrom(values, { PROOFSHEET_PORT: '70000' }), { status: 400 });
});

test('help runs from any directory without creating state', async (t) => {
  const { root } = await temporaryRoot(t);
  const result = spawnSync(process.execPath, ['--experimental-strip-types', ENTRY, '--help'], {
    cwd: tmpdir(),
    env: { ...process.env, PROOFSHEET_HOME: root },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Usage: proofsheet/);
  await assert.rejects(stat(root), { code: 'ENOENT' });
});

test('one private instance serves authenticated callers only', async (t) => {
  const { root } = await running(t);
  assert.equal(await startService({ root, startHost: fakeHost(), idleTimeoutMs: 60_000 }), undefined);
  assert.equal((await stat(root)).mode & 0o777, 0o700);
  assert.equal((await stat(join(root, 'service.json'))).mode & 0o777, 0o600);
  assert.equal((await stat(join(root, 'service.sock'))).mode & 0o777, 0o600);
  const manifest = await readManifest(root);
  assert.ok(manifest);
  await assert.rejects(exchange(root, { ...manifest, capability: 'wrong' }, 'list', {}), {
    status: 403,
  });
  await assert.rejects(exchange(root, { ...manifest, instance: 'stale' }, 'list', {}), {
    status: 403,
  });
  await assert.rejects(exchange(root, manifest, 'shell', {}), { code: 'unknown_command' });
});

test('stop releases the lock and a restart keeps the port and public origin', async (t) => {
  const { root, defer } = await temporaryRoot(t);
  const options = { root, idleTimeoutMs: 60_000 };
  const first = await startService({
    ...options,
    startHost: fakeHost(),
    port: 41_000,
    publicOrigin: 'https://mini.example.ts.net',
  });
  assert.ok(first);
  assert.deepEqual(await stopService(root), { stopped: true });
  await first.closed;
  assert.equal(await findService(root), undefined);
  assert.equal((await readManifest(root))?.capability, undefined);

  const refuse: StartHost = async () => {
    throw Object.assign(new Error('taken'), { code: 'EADDRINUSE' });
  };
  await assert.rejects(startService({ ...options, startHost: refuse, port: 42_000 }));
  assert.equal((await readManifest(root))?.port, 41_000);

  const second = await startService({ ...options, startHost: fakeHost() });
  assert.ok(second);
  defer(() => second.stop());
  assert.equal(second.port, 41_000);
  assert.equal(second.origin, 'https://mini.example.ts.net');
});

test('a killed service leaves no lock and recovers its port', async (t) => {
  const { root, defer } = await temporaryRoot(t);
  const module = new URL('../packages/cli/src/service.ts', import.meta.url).href;
  const script = `
    const { startService } = await import(${JSON.stringify(module)});
    await startService({
      root: ${JSON.stringify(root)},
      port: 43000,
      idleTimeoutMs: 60000,
      startHost: async ({ port }) => ({
        port, origin: 'http://127.0.0.1:' + port,
        invoke: async () => ({}), close: async () => {}, idle: async () => false,
      }),
    });
    console.log('ready');
  `;
  const child = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  defer(async () => {
    child.kill('SIGKILL');
    await exited;
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout.once('data', () => resolve());
    child.once('exit', (code) => reject(new Error(`child exited ${code}`)));
  });
  child.kill('SIGKILL');
  await exited;

  const service = await startService({ root, startHost: fakeHost(), idleTimeoutMs: 60_000 });
  assert.ok(service);
  defer(() => service.stop());
  assert.equal(service.port, 43_000);
  assert.ok(await findService(root));
});

test('an idle service stops itself', async (t) => {
  const { root } = await temporaryRoot(t);
  const host: Host = {
    port: 44_000,
    origin: 'http://127.0.0.1:44000',
    invoke: async () => ({}),
    close: async () => {},
    idle: async () => true,
  };
  const service = await startService({ root, startHost: async () => host, idleTimeoutMs: 20 });
  assert.ok(service);
  // The pending promise alone does not hold the loop; the service's socket does.
  await service.closed;
  assert.equal((await readManifest(root))?.status, 'stopped');
});

function review(items: () => unknown[], closed: () => unknown = () => false): Answer {
  return (command) => {
    if (command === 'claim') return { review: 'r1', lease: 'secret-lease' };
    if (command === 'resume') return { review: 'r1', closed: closed(), items: items() };
    if (command === 'open') {
      return { review: 'r1', revision: 2, url: 'http://127.0.0.1:1/r/r1#grant=abc' };
    }
    return { ok: true };
  };
}

test('poll retains a handle for delivered work and never prints the lease', async (t) => {
  const { cli, log, root } = await running(
    t,
    review(() => [{ id: 'i1', version: 1, status: 'received' }]),
  );
  const polled = await cli('poll', '--review', 'r1', '--owner', 'agent');
  assert.equal(polled.status, 0, polled.out);
  assert.equal(polled.body.result.status, 'items');
  assert.ok(!polled.out.includes('secret-lease'));
  const { handle } = polled.body.result;
  assert.equal((await stat(join(root, 'handles', `${handle}.json`))).mode & 0o777, 0o600);

  assert.equal((await cli('ack', '--item', 'i1:1')).status, 2);
  assert.equal((await cli('ack', '--handle', handle, '--item', 'i1:1')).status, 0);
  const ack = log.find((entry) => entry.command === 'ack');
  assert.equal(ack?.args.lease, 'secret-lease');
  assert.deepEqual(ack?.args.items, [{ id: 'i1', version: 1 }]);
  assert.equal(typeof ack?.args.operationId, 'string');

  assert.equal((await cli('release', '--handle', handle)).status, 0);
  assert.equal((await cli('renew', '--handle', handle)).status, 4);
});

test('an idle poll releases its lease; parked items do not end the wait', async (t) => {
  const { cli, log } = await running(
    t,
    review(() => [{ id: 'i1', version: 3, status: 'deferred' }]),
  );
  const polled = await cli('poll', '--review', 'r1', '--owner', 'agent', '--timeout-ms', '20');
  assert.equal(polled.body.result.status, 'idle');
  assert.equal(polled.body.result.handle, undefined);
  assert.ok(log.some((entry) => entry.command === 'release'));
  assert.equal((await cli('poll', '--review', 'r1', '--owner', 'a', '--timeout-ms', '7200001')).status, 2);
});

test('an explicit zero timeout returns immediately even with a connected browser', async (t) => {
  let resumed = false;
  const { cli } = await running(t, (command) => {
    if (command === 'claim') return { review: 'r1', lease: 'secret-lease' };
    if (command !== 'resume') return { ok: true };
    const items = resumed ? [{ id: 'late', version: 1, status: 'received' }] : [];
    resumed = true;
    return { review: 'r1', closed: 'open', browsers: 1, items };
  });
  const result = await cli('poll', '--review', 'r1', '--owner', 'agent', '--timeout-ms', '0');
  assert.equal(result.body.result.status, 'idle');
});

test('poll extends once when a browser connects and stays bounded by hardMaxMs', async () => {
  const { DEFAULT_WAIT_MS, MAX_WAIT_MS, waitForWork } = await import('../packages/cli/src/poll.ts');
  assert.equal(DEFAULT_WAIT_MS, 3_600_000);
  assert.equal(MAX_WAIT_MS, 7_200_000);
  let calls = 0;
  const started = Date.now();
  const extended = await waitForWork({
    review: 'r1',
    lease: 'l1',
    timeoutMs: 35,
    extendOnConnectMs: 90,
    hardMaxMs: 140,
    intervalMs: 15,
    call: async (command) => {
      if (command !== 'resume') return { ok: true };
      calls++;
      if (calls === 1) return { review: 'r1', closed: 'open', browsers: 1, items: [] };
      if (Date.now() - started >= 55) {
        return {
          review: 'r1',
          closed: 'open',
          browsers: 1,
          items: [{ id: 'after-extend', version: 1, status: 'received' }],
        };
      }
      return { review: 'r1', closed: 'open', browsers: 1, items: [] };
    },
  });
  assert.equal(extended.status, 'items');
  assert.equal(extended.retained, true);

  // Without items, repeated browser presence never extends past hardMaxMs.
  const boundedStart = Date.now();
  const capped = await waitForWork({
    review: 'r1',
    lease: 'l1',
    timeoutMs: 30,
    extendOnConnectMs: 200,
    hardMaxMs: 70,
    intervalMs: 10,
    call: async (command) =>
      command === 'resume' ? { review: 'r1', closed: 'open', browsers: 1, items: [] } : { ok: true },
  });
  assert.equal(capped.status, 'idle');
  assert.equal(capped.retained, false);
  assert.ok(Date.now() - boundedStart < 180);
});

test('poll stays alive across hidden-tab browser disconnects and respects explicit disconnect grace', async (t) => {
  let calls = 0;
  const { cli } = await running(t, (command) => {
    if (command === 'claim') return { lease: 'secret-lease' };
    if (command === 'resume') {
      calls++;
      if (calls === 1) return { review: 'r1', closed: 'open', browsers: 1, items: [] };
      if (calls === 2) return { review: 'r1', closed: 'open', browsers: 0, items: [] };
      return {
        review: 'r1',
        closed: 'open',
        browsers: 1,
        items: [{ id: 'i-after-tab-switch', version: 1, status: 'received' }],
      };
    }
    return { ok: true };
  });
  const kept = await cli('poll', '--review', 'r1', '--owner', 'agent', '--timeout-ms', '5000');
  assert.equal(kept.status, 0, kept.out);
  assert.equal(kept.body.result.status, 'items');
  assert.equal(kept.body.result.items[0].id, 'i-after-tab-switch');

  let discCalls = 0;
  const { cli: cliDisc } = await running(
    t,
    (command) => {
      if (command === 'claim') return { lease: 'secret-lease' };
      if (command === 'resume') {
        discCalls++;
        return { review: 'r1', closed: 'open', browsers: discCalls === 1 ? 1 : 0, items: [] };
      }
      return { ok: true };
    },
    { PROOFSHEET_DISCONNECT_GRACE_MS: '0' },
  );
  const disc = await cliDisc('poll', '--review', 'r1', '--owner', 'agent', '--timeout-ms', '5000');
  assert.equal(disc.status, 0, disc.out);
  assert.equal(disc.body.result.status, 'disconnected');
});

test('a replaced listener is told so and gets no items', async (t) => {
  const answer = review(() => [{ id: 'i1', status: 'received' }]);
  const { cli } = await running(t, (command, args) => {
    if (command === 'renew') throw Object.assign(new Error('fenced'), { status: 409 });
    return answer(command, args);
  });
  const polled = await cli('poll', '--review', 'r1', '--owner', 'agent');
  assert.equal(polled.body.result.status, 'replaced');
  assert.equal(polled.body.result.items, undefined);
});

test('an uncertain reply is retried under the same operation ID', async (t) => {
  let fail = true;
  const answer = review(() => []);
  const { cli, log } = await running(t, (command, args) => {
    if (command === 'reply' && fail) {
      fail = false;
      throw Object.assign(new Error('lost'), { status: 503, code: 'uncertain' });
    }
    return answer(command, args);
  });
  const { handle } = (await cli('claim', '--review', 'r1', '--owner', 'agent')).body.result;
  const reply = ['reply', '--handle', handle, '--agent-reply', 'Done'];
  const lost = await cli(...reply);
  assert.equal(lost.status, 5);
  const status = await cli('resume', '--review', 'r1');
  assert.equal(status.body.result.pendingOperations[0].operationId, lost.body.error.operationId);
  assert.equal((await cli(...reply)).status, 0);
  const ids = log.filter((entry) => entry.command === 'reply').map((e) => e.args.operationId);
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
});

test('open returns the sign-in link and revise withholds it', async (t) => {
  const { cli, log } = await running(
    t,
    review(() => []),
  );
  const source = 'my plan.html';
  const opened = await cli('open', '--json', '--', source);
  assert.match(opened.body.result.url, /#grant=abc$/);
  assert.match(String(log[0]?.args.path), /my plan\.html$/);
  const revised = await cli('revise', '--base', '1', '--json', '--', source);
  assert.equal(revised.body.result.url, 'http://127.0.0.1:1/r/r1');

  await cli('revise', '--review', 'r1', '--base', '1', '--json', '--', 'new folder/plan.json');
  assert.deepEqual([log.at(-1)?.args.review, log.at(-1)?.args.base], ['r1', 1]);
  await cli('open', '--new', '--json', '--', source);
  assert.equal(log.at(-1)?.args.fresh, true);
  const calls = log.length;
  for (const wrong of [
    ['revise', '--review', 'r1'],
    ['revise', '--review', 'r1', '--base', '1', '--reopen'],
    ['revise', '--base', '1', '--new'],
    ['open', '--review', 'r1'],
    ['open', '--new', '--base', '1'],
    ['open', '--new', '--reopen'],
    ['open', '--new', '--handle', 'held'],
  ])
    assert.equal((await cli(...wrong, '--json', '--', source)).status, 2);
  assert.equal(log.length, calls);
});

test('the service never writes its capability to command output', async (t) => {
  const { cli, root } = await running(t, () => []);
  const listed = await cli('list');
  const { capability } = JSON.parse(await readFile(join(root, 'service.json'), 'utf8'));
  assert.deepEqual(listed.body.result, []);
  assert.ok(!listed.out.includes(capability));
});

test('setup pickup --detect checks live service reload status and rejects invalid flag combinations', async (t) => {
  const { cli, root } = await running(t, () => []);
  const { main } = await import('../packages/cli/src/main.ts');
  const { writeFileSync } = await import('node:fs');
  const fakeBin = join(root, 'fake-orca');
  writeFileSync(fakeBin, '#!/bin/sh\necho "{}"\n', { mode: 0o700 });

  const runCli = async (argv: string[], env: Record<string, string>) => {
    let out = '';
    let err = '';
    const status = await main(argv, {
      env: { PROOFSHEET_HOME: root, ...env },
      cwd: root,
      stdout: (s) => {
        out += s;
      },
      stderr: (s) => {
        err += s;
      },
      stdin: async () => '',
    });
    return { status, out, err, body: out ? JSON.parse(out) : null };
  };

  // Rejects --detect combined with mutation flags or non-pickup setup kinds.
  assert.equal((await cli('setup', 'pickup', '--detect', '--harness', 'orca')).status, 2);
  assert.equal((await cli('setup', 'hooks', '--detect')).status, 2);

  // Unconfigured Orca session reports setup_available.
  const first = await runCli(['setup', 'pickup', '--detect', '--json'], {
    ORCA_AGENT_SESSION_ID: 'sess-live-1',
    ORCA_CLI_COMMAND: fakeBin,
  });
  assert.equal(first.status, 0);
  assert.equal(first.body.result.status, 'setup_available');
  assert.equal(first.body.result.serviceRunning, true);
  assert.equal(first.body.result.servicePickupConfigured, false);
  assert.equal(first.out.includes('sess-live-1'), false);

  // After writing pickup.json while the existing service is still running, --detect reports restart_required.
  const preview = await runCli(['setup', 'pickup', '--harness', 'orca', '--bin', fakeBin, '--json'], {});
  assert.equal(preview.status, 0);
  const applied = await runCli(
    [
      'setup',
      'pickup',
      '--harness',
      'orca',
      '--bin',
      fakeBin,
      '--confirm',
      preview.body.result.confirmation,
      '--json',
    ],
    {},
  );
  assert.equal(applied.status, 0);

  const after = await runCli(['setup', 'pickup', '--detect', '--json'], {
    ORCA_AGENT_SESSION_ID: 'sess-live-1',
  });
  assert.equal(after.status, 0);
  assert.equal(after.body.result.status, 'restart_required');
  assert.equal(after.body.result.restartRequired, true);
});

test('pickup detection rejects empty mutation flags without creating home', async (t) => {
  const { root, directory } = await temporaryRoot(t);
  const detect = (kind: string, ...flags: string[]) =>
    main(['setup', kind, '--detect', '--json', ...flags], {
      env: { PROOFSHEET_HOME: root },
      cwd: directory,
      stdout: () => {},
      stderr: () => {},
      stdin: async () => '',
    });
  assert.equal(await detect('pickup'), 0);
  for (const flag of ['harness', 'bin', 'id', 'env', 'label', 'host-id', 'confirm', 'target']) {
    assert.equal(await detect('pickup', '--' + flag + '='), 2, flag);
  }
  assert.equal(await detect('pickup', '--undo'), 2);
  for (const kind of ['plugin', 'hooks']) assert.equal(await detect(kind), 2);
  await assert.rejects(stat(root), { code: 'ENOENT' });
});

test('detect requires restart when a running pickup host lacks the newly configured harness', async (t) => {
  const { root, directory, defer } = await temporaryRoot(t);
  const { writeFileSync } = await import('node:fs');
  const { runPickupSetup } = await import('../packages/cli/src/setup.ts');
  const { loadPickupConfig } = await import('../packages/host/src/pickup/config.ts');
  const fakeBin = join(directory, 'fake-adapter');
  writeFileSync(fakeBin, '#!/bin/sh\necho "{}"\n', { mode: 0o700 });
  function enable(harness: 'orca' | 'paseo') {
    const options = { root, env: {}, harness, bin: fakeBin };
    runPickupSetup({ ...options, confirm: runPickupSetup(options).confirmation });
  }
  enable('orca');
  const service = await startService({
    root,
    startHost: fakeHost(),
    idleTimeoutMs: 60_000,
    pickup: loadPickupConfig(root, {}),
  });
  assert.ok(service);
  defer(() => service.stop());
  enable('paseo');
  let out = '';
  const status = await main(['setup', 'pickup', '--detect', '--json'], {
    env: { PROOFSHEET_HOME: root, PASEO_CONVERSATION_ID: 'paseo-private' },
    cwd: root,
    stdout: (text) => (out += text),
    stderr: () => {},
    stdin: async () => '',
  });
  assert.equal(status, 0);
  assert.equal(JSON.parse(out).result.status, 'restart_required');
  assert.doesNotMatch(out, /paseo-private/);
});

test('auto-restart upgrades an idle stale host while preserving active listeners and newer hosts', async (t) => {
  const { createServer } = await import('node:net');
  const { randomBytes, randomUUID } = await import('node:crypto');
  const { chmod, rm } = await import('node:fs/promises');
  const { compareSemver, ensureService, shouldAutoRestart, stopService } =
    await import('../packages/cli/src/client.ts');
  const { encodeFrame, FrameDecoder, PROTOCOL, VERSION } = await import('../packages/cli/src/protocol.ts');
  const { acquireLock, prepareRoot, socketPath, writeManifest } =
    await import('../packages/cli/src/state.ts');

  assert.equal(compareSemver('0.1.6', '0.1.5'), 1);
  assert.equal(compareSemver('0.1.5', '0.1.5'), 0);
  assert.equal(compareSemver('0.1.4', '0.1.5'), -1);
  assert.equal(compareSemver('0.1.6-rc.1', '0.1.5'), undefined);
  assert.equal(shouldAutoRestart('0.1.0', '0.1.5', {}), true);
  assert.equal(shouldAutoRestart('0.1.5', '0.1.5', {}), false);
  assert.equal(shouldAutoRestart('99.0.0', '0.1.5', {}), false);
  assert.equal(shouldAutoRestart('0.1.0', '0.1.5', { PROOFSHEET_NO_AUTO_RESTART: '1' }), false);

  assert.equal(shouldAutoRestart('0.1.0', '0.1.5', { PROOFSHEET_NO_AUTO_RESTART: 'true' }), false);
  assert.equal(compareSemver('0.10.0', '0.9.9'), 1);
  assert.equal(compareSemver('0.1.5', '0.01.0'), undefined);

  async function startFakeVersionHost(options: {
    root: string;
    version: string;
    reviews: unknown[] | 'disconnect' | 'concurrent-stop';
    publicOrigin?: string;
  }) {
    await prepareRoot(options.root);
    const lock = await acquireLock(options.root, 500);
    assert.ok(lock);
    const instance = randomUUID();
    const capability = randomBytes(32).toString('base64url');
    const sock = socketPath(options.root);
    await rm(sock, { force: true });
    let publications = 0;
    let stops = 0;
    let closed = false;
    const server = createServer((socket) => {
      const decoder = new FrameDecoder();
      socket.on('data', (chunk: Buffer) => {
        const [req] = decoder.push(chunk) as { id: string; command: string }[];
        if (!req) return;
        let result: unknown = {};
        let stopping = false;
        if (req.command === 'ping') {
          result = {
            protocol: PROTOCOL,
            version: options.version,
            instance,
            port: 0,
            origin: 'http://127.0.0.1:0',
            ...(options.publicOrigin ? { publicOrigin: options.publicOrigin } : {}),
          };
        } else if (req.command === 'list') {
          if (options.reviews === 'concurrent-stop') {
            void close();
            socket.destroy();
            return;
          }
          if (options.reviews === 'disconnect') {
            socket.destroy();
            return;
          }
          result = options.reviews;
        } else if (req.command === 'open') {
          publications++;
          result = { review: 'other', url: 'http://127.0.0.1:1/r/other' };
        } else if (req.command === 'stop') {
          stops += 1;
          stopping = true;
          result = { stopping: true };
        }
        const reply = encodeFrame({ v: PROTOCOL, id: req.id, ok: true, result });
        if (stopping) {
          socket.end(reply, () => void close());
        } else {
          socket.end(reply);
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(sock, () => resolve());
    });
    await chmod(sock, 0o600);
    await writeManifest(options.root, {
      v: 1,
      instance,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      status: 'running',
      port: 0,
      origin: 'http://127.0.0.1:0',
      capability,
      ...(options.publicOrigin ? { publicOrigin: options.publicOrigin } : {}),
    });
    async function close() {
      if (closed) return;
      closed = true;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await writeManifest(options.root, {
        v: 1,
        instance,
        pid: process.pid,
        startedAt: new Date().toISOString(),
        status: 'stopped',
        port: 0,
        ...(options.publicOrigin ? { publicOrigin: options.publicOrigin } : {}),
      });
      lock!.release();
    }
    return { instance, close, stops: () => stops, publications: () => publications };
  }

  // Real host states, legacy presence, incomplete data and lost replies all prevent a stop.
  for (const listener of ['present', 'waiting', 'busy', undefined, 'disconnect']) {
    const { root, defer } = await temporaryRoot(t);
    const fake = await startFakeVersionHost({
      root,
      version: '0.1.0',
      reviews:
        listener === 'disconnect' ? 'disconnect' : [{ listener: 'absent' }, { review: 'r1', listener }],
    });
    defer(async () => {
      await stopService(root);
      await fake.close();
    });
    const running = await ensureService(root, {}, { ...process.env, PROOFSHEET_NO_AUTO_RESTART: '0' });
    assert.equal(running.info.version, '0.1.0');
    if (listener === 'busy') {
      // This service ignores the review ID. It would update the review that owns the path.
      await writeFile(join(root, 'other.json'), '{}');
      const run = (...args: string[]) =>
        main([...args, '--', 'other.json'], {
          env: { PROOFSHEET_HOME: root },
          cwd: root,
          stdout: () => {},
          stderr: () => {},
          stdin: async () => '',
        });
      assert.notEqual(await run('revise', '--review', 'r1', '--base', '1'), 0);
      assert.equal(fake.publications(), 0);
      // Publishing by path still works while someone is listening there.
      assert.equal(await run('open'), 0);
      assert.equal(fake.publications(), 1);
    }
    assert.equal(fake.stops(), 0);
  }

  // 2. Newer host is NEVER downgraded.
  {
    const { root, defer } = await temporaryRoot(t);
    const fake = await startFakeVersionHost({ root, version: '99.0.0', reviews: [] });
    defer(() => fake.close());
    const running = await ensureService(root, {}, { ...process.env, PROOFSHEET_NO_AUTO_RESTART: '0' });
    assert.equal(running.info.version, '99.0.0');
    assert.equal(fake.stops(), 0);
  }

  // 3. Opt-out env disables auto-restart.
  {
    const { root, defer } = await temporaryRoot(t);
    const fake = await startFakeVersionHost({ root, version: '0.1.0', reviews: [] });
    defer(() => fake.close());
    const running = await ensureService(root, {}, { ...process.env, PROOFSHEET_NO_AUTO_RESTART: '1' });
    assert.equal(running.info.version, '0.1.0');
    assert.equal(fake.stops(), 0);
  }

  // A concurrent stop during list must also converge on the upgraded host.
  for (const concurrentStop of [false, true]) {
    const { root, defer } = await temporaryRoot(t);
    const fake = await startFakeVersionHost({
      root,
      version: '0.1.0',
      reviews: concurrentStop ? 'concurrent-stop' : [{ review: 'r1', listener: 'absent' }],
      publicOrigin: 'https://review.example.test:4488',
    });
    defer(async () => {
      await stopService(root).catch(() => {});
      await fake.close();
    });
    await assert.rejects(ensureService(root, { port: 4001 }, {}), { code: 'service_settings_differ' });
    assert.equal(fake.stops(), 0);
    const running = await ensureService(root, {}, { ...process.env, PROOFSHEET_NO_AUTO_RESTART: '0' });
    assert.equal(fake.stops(), concurrentStop ? 0 : 1);
    assert.equal(running.info.version, VERSION);
    assert.equal(running.info.publicOrigin, 'https://review.example.test:4488');
    await stopService(root);
  }
});
