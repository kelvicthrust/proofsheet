// M5 end-to-end readiness rehearsal: exercises the compiled dist CLI on a
// multi-document packet (spec, diff, interactive modal, Mermaid diagram,
// questions, explicit approval), full ack/reply/revise/approve/end lifecycle,
// backup -> destructive remove -> verified restore (--rotate-identity) rollback
// rehearsal, standalone offline export, and Orca 1.4.x CLI envelope parsing.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createInterface } from 'node:readline';
import { normalizeOrcaInspect, normalizeOrcaSend } from '../packages/host/src/pickup/exec.ts';
import { observed } from '../packages/host/src/pickup/providers.ts';

const DIST_CLI = resolve('dist/cli/src/index.js');

function tempDir(t: TestContext, prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function cli(args: string[], env: NodeJS.ProcessEnv, cwd: string) {
  const out = execFileSync(process.execPath, [DIST_CLI, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 15_000,
  });
  return JSON.parse(out);
}

async function startCompiledServer(env: NodeJS.ProcessEnv, cwd: string) {
  const child = spawn(process.execPath, [DIST_CLI, 'server', '--port', '0'], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const rl = createInterface({ input: child.stdout });
  let origin = '';
  for await (const line of rl) {
    const match = /https?:\/\/\S+/.exec(line);
    if (match) {
      origin = match[0];
      break;
    }
  }
  rl.close();
  assert.ok(origin, 'Expected compiled server to print listening origin');
  return {
    origin,
    child,
    async stop() {
      try {
        execFileSync(process.execPath, [DIST_CLI, 'stop'], {
          cwd,
          env: { ...process.env, ...env },
          timeout: 5_000,
        });
      } catch {}
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise<void>((r) => child.once('exit', () => r()));
        child.kill('SIGTERM');
        await exited;
      }
    },
  };
}

test('M5 real Orca 1.4.x CLI inspect & send envelope normalization', () => {
  const req = {
    provider: 'orca' as const,
    operation: 'agent.show' as const,
    hostId: 'mac-mini',
    conversationId: 'orca_session_id:dcc3be8c-f19a-4d35-b8ca-c7614c20293f',
  };
  const envelope = {
    ok: true,
    result: {
      orcaSessionId: 'dcc3be8c-f19a-4d35-b8ca-c7614c20293f',
      kind: 'chat',
      places: [
        {
          orcaSessionId: 'dcc3be8c-f19a-4d35-b8ca-c7614c20293f',
          kind: 'chat',
          hostId: 'local',
          worktreeId: '51f68f1d::/workspace/proofsheet/demo',
          paneKey: 'structured-agent-session-dcc3be8c:1d5f1cf1',
          title: 'Proofsheet M5 Verification',
        },
      ],
    },
    _meta: { runtimeId: '4febbc72-b023-4bae-a45c-854949babb94' },
  };
  const normalized = normalizeOrcaInspect(req, envelope);
  const source = observed('orca', 'mac-mini', req.conversationId, normalized);
  assert.ok(source);
  assert.equal(source.workspaceId, '/workspace/proofsheet/demo');
  assert.equal(source.providerInstance, '4febbc72-b023-4bae-a45c-854949babb94');
  assert.equal(source.generation, 'structured-agent-session-dcc3be8c:1d5f1cf1');
  assert.equal(source.label, 'Proofsheet M5 Verification');

  const place = envelope.result.places[0]!;
  const inspect = (result: unknown) =>
    observed('orca', req.hostId, req.conversationId, normalizeOrcaInspect(req, { ...envelope, result }));
  for (const places of [
    [place, place],
    [{ ...place, hostId: 'remote' }],
    [place, { ...place, hostId: 'remote' }],
    [place, { ...place, kind: 'terminal' }],
    [{ ...place, worktreeId: 'repo::relative' }],
    [{ ...place, paneKey: 'invalid key' }],
  ]) {
    assert.equal(inspect({ ...envelope.result, places }), null);
  }
  assert.equal(inspect({ ...envelope.result, kind: 'terminal' }), null);
  assert.equal(inspect({ ...envelope.result, orcaSessionId: 'other' }), null);
  const titled = inspect({ ...envelope.result, places: [{ ...place, title: place.orcaSessionId }] });
  assert.ok(!titled?.label.includes(place.orcaSessionId));

  assert.equal(
    normalizeOrcaInspect(req, {
      ok: true,
      result: {
        orcaSessionId: 'dcc3be8c-f19a-4d35-b8ca-c7614c20293f',
        kind: 'terminal',
        places: [
          { orcaSessionId: 'dcc3be8c-f19a-4d35-b8ca-c7614c20293f', kind: 'terminal', hostId: 'local' },
        ],
      },
      _meta: { runtimeId: 'rt-1' },
    }),
    null,
  );

  assert.deepEqual(normalizeOrcaSend({ ok: true, id: 'req-1', result: { requestId: 'orca-req-9' } }), {
    outcome: 'admitted',
    requestId: 'orca-req-9',
  });
  assert.deepEqual(normalizeOrcaSend({ ok: false, error: { code: 'refused' } }), { outcome: 'refused' });
});

test('Orca transport uncertainty is neither admission nor a confirmed refusal', () => {
  for (const reply of [
    { ok: true, id: 'rpc-correlation', result: {} },
    { ok: true, result: { requestId: 'invalid id' } },
    { ok: false, error: { code: 'timeout' } },
  ]) {
    assert.equal(normalizeOrcaSend(reply), null);
  }
});

test('M5 multi-document workflow, revision acceptance, offline export, and backup/restore rollback rehearsal via compiled dist CLI', async (t) => {
  assert.ok(existsSync(DIST_CLI), 'Build dist/cli/src/index.js before running M5 workflow rehearsal');
  const work = tempDir(t, 'ps-m5-w-');
  const home = tempDir(t, 'ps-m5-h-');
  const backupDir = join(tempDir(t, 'ps-m5-bk-'), 'snapshot');
  const restoreHome = join(tempDir(t, 'ps-m5-rs-'), 'restored-home');
  const exportOut = join(work, 'm5-offline.export.html');
  const env = {
    PROOFSHEET_HOME: home,
    PROOFSHEET_IDLE_TIMEOUT_MS: '0',
    PROOFSHEET_PUBLIC_URL: '',
    PROOFSHEET_ALLOWED_HOSTS: '',
    PROOFSHEET_PORT: '0',
  };

  copyFileSync('tests/fixtures/modal.html', join(work, 'modal.html'));
  const packet = {
    schemaVersion: 1,
    key: 'm5-multidoc-rehearsal',
    project: 'Proofsheet M5',
    title: 'Multi-document readiness review',
    summary: 'Spec, diff, interactive modal, diagram, and explicit revision approval.',
    outcome: 'Confirm M5 multi-document workflow, revision acceptance, and rollback readiness.',
    changes: [{ block: 'diff-main', summary: 'Tightened rollback invariant' }],
    sources: [{ id: 's1', title: 'S5 plan', uri: 'https://example.invalid/s5' }],
    assets: [{ id: 'modal', path: 'modal.html', mediaType: 'text/html' }],
    documents: [
      {
        id: 'spec',
        title: 'Specification',
        sources: ['s1'],
        blocks: [
          { kind: 'prose', id: 'spec-intro', markdown: 'Keep previous revisions accessible during review.' },
          {
            kind: 'diagram',
            id: 'flow-diag',
            source: 'flowchart LR\n  A[Submit] --> B[SQLite Commit]\n  B --> C[Receipt]',
            alt: 'Commit before receipt',
          },
          { kind: 'preview', id: 'modal-prev', title: 'Confirmation dialog', asset: 'modal', resources: [] },
        ],
      },
      {
        id: 'diff',
        title: 'Proposed diff',
        sources: ['s1'],
        blocks: [
          {
            kind: 'diff',
            id: 'diff-main',
            language: 'diff',
            body: '-rmSync(path)\n+commitFirstThenReclaim(path)',
          },
        ],
      },
    ],
    questions: [
      {
        id: 'Q7',
        context: 'spec-intro',
        required: true,
        kind: 'single',
        prompt: 'Which history policy should ship?',
        why: 'Affects revision navigation.',
        options: [
          {
            value: 'keep-five',
            label: 'Keep last five revisions',
            consequence: 'Keeps recent comparisons one click away.',
          },
          {
            value: 'current-only',
            label: 'Current only',
            consequence: 'Hides prior revisions from the bar.',
          },
        ],
        recommend: 'keep-five',
        custom: true,
      },
      {
        id: 'approve-m5',
        context: 'diff-main',
        required: false,
        kind: 'approval',
        scope: 'm5-readiness',
        prompt: 'Approve this multi-document candidate?',
        why: 'Records explicit revision-bound acceptance.',
        covers: ['spec', 'diff'],
        requires: ['Q7'],
      },
    ],
  };
  const packetFile = join(work, 'm5-packet.json');
  writeFileSync(packetFile, JSON.stringify(packet, null, 2));

  // 1. Validate + offline export (preview -> confirm -> verify zero secrets/tokens)
  const valid = cli(['validate', '--json', '--', packetFile], env, work);
  assert.equal(valid.ok, true);
  const expPrev = cli(['export', '--json', '--out', exportOut, '--', packetFile], env, work).result;
  assert.ok(expPrev.confirmation);
  assert.equal(existsSync(exportOut), false);
  const expDone = cli(
    ['export', '--json', '--out', exportOut, '--confirm', expPrev.confirmation, '--', packetFile],
    env,
    work,
  ).result;
  assert.ok(expDone.bytes > 0);
  assert.equal(existsSync(exportOut), true);
  const exportedHtml = readFileSync(exportOut, 'utf8');
  assert.match(exportedHtml, /Multi-document readiness review/);
  assert.doesNotMatch(exportedHtml, /#grant=|bearer|requestToken/i);

  // 2. Start compiled service, open multi-doc review, submit Q7 + modal annotation, ack, reply, revise, approve, end
  const srv = await startCompiledServer(env, work);
  t.after(() => srv.stop());
  assert.match(srv.origin, /^http:\/\/127\.0\.0\.1:\d+$/);

  const opened = cli(['open', '--json', '--no-open', '--', packetFile], env, work).result;
  const review = opened.review as string;
  const grant = new URL(opened.url as string).hash.split('=')[1]!;
  const ses = (await (
    await fetch(`${srv.origin}/v1/reviews/${review}/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.origin },
      body: JSON.stringify({ grant }),
    })
  ).json()) as { bearer: string; requestToken: string };
  const auth = {
    Authorization: `Bearer ${ses.bearer}`,
    'X-Proofsheet-Request': ses.requestToken,
    'Content-Type': 'application/json',
    Origin: srv.origin,
  };

  const state1 = (await (
    await fetch(`${srv.origin}/v1/reviews/${review}/state`, { headers: auth })
  ).json()) as {
    digest: string;
    epoch: number;
    revision: number;
    serviceId: string;
  };
  const submitRes = await fetch(`${srv.origin}/v1/reviews/${review}/batches`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({
      schemaVersion: 1,
      review,
      epoch: state1.epoch,
      revision: state1.revision,
      digest: state1.digest,
      batchId: 'B-M5-1',
      end: false,
      items: [
        {
          id: 'A-Q7',
          kind: 'answer',
          question: 'Q7',
          version: 0,
          answer: { kind: 'choice', values: ['keep-five'] },
          note: 'Show five revisions.',
        },
        {
          id: 'N-MODAL',
          kind: 'annotation',
          note: 'Confirm modal button stays reachable.',
          anchor: {
            kind: 'region',
            block: 'modal-prev',
            frame: 'modal-prev',
            viewport: [1280, 800],
            bounds: [0.2, 0.3, 0.15, 0.05],
          },
        },
      ],
    }),
  });
  assert.equal(submitRes.status, 200);

  const claimed = cli(
    ['resume', '--json', '--review', review, '--claim', '--owner', 'm5-agent'],
    env,
    work,
  ).result;
  assert.equal(claimed.items.length, 2);
  cli(['ack', '--json', '--handle', claimed.handle, '--item', 'A-Q7:1', '--item', 'N-MODAL:1'], env, work);

  // Publish revision 2 and record per-item outcomes
  packet.summary = 'Revision 2: updated history retention to five revisions.';
  writeFileSync(packetFile, JSON.stringify(packet, null, 2));
  const rev2 = cli(
    ['revise', '--json', '--base', '1', '--handle', claimed.handle, '--', packetFile],
    env,
    work,
  ).result;
  assert.equal(rev2.revision, 2);

  const replyFile = join(work, 'reply.json');
  writeFileSync(
    replyFile,
    JSON.stringify({
      text: 'Applied Q7 and verified modal.',
      items: [
        { id: 'A-Q7', version: 2, outcome: 'applied', revision: 2 },
        { id: 'N-MODAL', version: 2, outcome: 'answered' },
      ],
    }),
  );
  cli(['reply', '--json', '--handle', claimed.handle, '--input', replyFile], env, work);
  cli(['release', '--json', '--handle', claimed.handle], env, work);

  // Explicit owner approval on revision 2
  const state2 = (await (
    await fetch(`${srv.origin}/v1/reviews/${review}/state`, { headers: auth })
  ).json()) as {
    digest: string;
    epoch: number;
    revision: number;
    version: number;
  };
  const approveRes = await fetch(`${srv.origin}/v1/reviews/${review}/decisions`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({
      operationId: 'op-approve-m5',
      kind: 'accept',
      epoch: state2.epoch,
      revision: state2.revision,
      version: state2.version,
      question: 'approve-m5',
      scope: 'm5-readiness',
      digest: state2.digest,
    }),
  });
  assert.equal(approveRes.status, 200);
  // The approval reaches the agent through the CLI and is accounted for like other feedback.
  const approved = cli(['resume', '--json', '--review', review, '--claim'], env, work).result;
  assert.equal(approved.items.length, 1);
  assert.equal(approved.items[0].body.kind, 'approval');
  assert.equal(approved.items[0].body.digest, state2.digest);
  cli(['ack', '--json', '--handle', approved.handle, '--item', `${approved.items[0].id}:1`], env, work);
  writeFileSync(
    replyFile,
    JSON.stringify({
      text: 'Approval received.',
      items: [{ id: approved.items[0].id, version: 2, outcome: 'answered' }],
    }),
  );
  cli(['reply', '--json', '--handle', approved.handle, '--input', replyFile], env, work);
  cli(['release', '--json', '--handle', approved.handle], env, work);
  cli(['end', '--json', '--review', review, '--epoch', '1', '--head', '2'], env, work);

  // 3. Rollback rehearsal: backup -> remove review -> stop -> restore --rotate-identity -> boot restored service!
  const bk = cli(['backup', '--json', '--out', backupDir], env, work).result;
  assert.ok(bk.objectCount >= 1);

  const remPrev = cli(['remove', '--json', '--review', review], env, work).result;
  const remDone = cli(
    ['remove', '--json', '--review', review, '--confirm', remPrev.confirmation],
    env,
    work,
  ).result;
  assert.equal(remDone.removed, true);
  assert.equal(cli(['list', '--json'], env, work).result.length, 0);

  await srv.stop();

  const restEnv = { ...env, PROOFSHEET_HOME: restoreHome };
  const restPrev = cli(
    ['restore', '--json', '--from', backupDir, '--to', restoreHome, '--rotate-identity'],
    env,
    work,
  ).result;
  assert.equal(restPrev.valid, true);
  assert.equal(restPrev.restored, false);
  const restDone = cli(
    [
      'restore',
      '--json',
      '--from',
      backupDir,
      '--to',
      restoreHome,
      '--rotate-identity',
      '--confirm',
      restPrev.confirmation,
    ],
    env,
    work,
  ).result;
  assert.equal(restDone.restored, true);
  assert.notEqual(restDone.serviceId, state1.serviceId);

  // Boot a real compiled service against the restored state root and verify full recovery!
  const restoredSrv = await startCompiledServer(restEnv, work);
  t.after(() => restoredSrv.stop());
  const listedRestored = cli(['list', '--json'], restEnv, work).result;
  assert.equal(listedRestored.length, 1);
  assert.equal(listedRestored[0].review, review);
  const restoredStatus = cli(['status', '--json', '--review', review], restEnv, work).result;
  assert.equal(restoredStatus.head, 2);
  assert.equal(restoredStatus.closed, 'agent');
  await restoredSrv.stop();
});
