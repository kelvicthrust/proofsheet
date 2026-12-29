import { test, expect } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

test('one question, modal annotation, retry after lost reply, listener and revision', async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), 'proof-test-'));
  const home = join(root, 'host'),
    entry = resolve('dist/cli/src/index.js');
  const env = { ...process.env, PROOFSHEET_HOME: home, PROOFSHEET_PORT: '0', PROOFSHEET_PUBLIC_URL: '' };
  const run = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, [entry, '--json', ...args], { env, encoding: 'utf8', timeout: 6000 }),
    ).result;
  const server = spawn(process.execPath, [entry, 'server', '--json'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(server, 'exit');
  server.stderr.on('data', (d) => process.stderr.write(d));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const out = createInterface({ input: server.stdout });
    await Promise.race([
      once(out, 'line'),
      exited.then(() => {
        throw Error('service quit');
      }),
    ]);
    const file = join(root, '-review.json');
    const fixture = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
    fixture.documents[0].blocks[1].resources = ['script', 'style'];
    fixture.assets.push(
      { id: 'script', path: 'demo.js', mediaType: 'text/javascript' },
      { id: 'style', path: 'demo.css', mediaType: 'text/css' },
    );
    writeFileSync(file, JSON.stringify(fixture));
    writeFileSync(join(root, 'demo.js'), "document.body.dataset.ready='yes'");
    writeFileSync(join(root, 'demo.css'), '#open-native { letter-spacing: 2px }');
    writeFileSync(
      join(root, 'modal.html'),
      readFileSync('docs/parity/fixtures/modal.html', 'utf8') +
        '<link rel="stylesheet" href="demo.css"><script src="demo.js"></script>',
    );
    const { review, url } = run('open', '--no-open', '--', file);
    await page.goto(url);
    await expect(page.locator('#doc h1')).toHaveText('History policy');
    expect(page.url()).not.toContain('grant=');
    const phone = page.viewportSize()!.width < 761;
    await page.locator('#block-history').evaluate((block) => {
      const range = document.createRange();
      range.selectNodeContents(block);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.locator('#pick').click();
    await expect(page.locator('#composer .quote')).toHaveText(
      'Keep previous revisions available during review.',
    );
    await page.locator('#composer .x').click();
    if (phone) await page.locator('#sheetBar').click();
    const row = page.locator('[data-question="Q7"]');
    if (!(await row.locator('textarea').isVisible())) await row.locator('.q-h').click();
    await row.locator('input[type=radio]').first().check();
    await row.locator('textarea').fill('Show three');
    await row.locator('[data-action=queue]').click();
    await row.locator('textarea').fill('Show five');
    await expect(row.locator('[data-action=queue]')).toHaveText('Update queue');
    await row.locator('[data-action=queue]').click();
    if (phone) await page.locator('#fold').click();
    await page.getByRole('button', { name: 'Prototype', exact: true }).click();
    const frame = page.frameLocator('#view-prototype iframe');
    await expect(frame.locator('body')).toHaveAttribute('data-ready', 'yes');
    await expect(frame.locator('#open-native')).toHaveCSS('letter-spacing', '2px');
    // Local scripts run in an opaque frame. They cannot read the host or contact it.
    let contacted = false;
    await page.route('**/preview-isolation-check', (route) => {
      contacted = true;
      return route.fulfill({ status: 204 });
    });
    const isolated = await frame.locator('body').evaluate(async (_, origin) => {
      try {
        void parent.document;
        return false;
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error;
      }
      return fetch(origin + '/preview-isolation-check', { mode: 'no-cors' }).then(
        () => false,
        () => true,
      );
    }, new URL(url).origin);
    expect(isolated).toBe(true);
    expect(contacted).toBe(false);
    await frame.locator('#open-native').click();
    await page.locator('#annotate').click();
    await frame.locator('#native-action').click();
    await expect(frame.locator('#native')).toHaveAttribute('open', '');
    await page.locator('#composer textarea').fill('Clarify button');
    await page.locator('#composer [data-action=queue]').click();
    await expect(page.locator('#obCount')).toHaveText('2');
    await page.reload();
    await expect(page.locator('#obCount')).toHaveText('2');
    await page.locator('#outboxBtn').click();
    await page.locator('#obMsg').fill('Q7 first please');
    await expect(page.locator('#obCount')).toHaveText('3');
    let dropped = false;
    await page.route('**/batches', async (route) => {
      const response = await route.fetch();
      expect(response.status(), await response.text()).toBe(200);
      dropped = true;
      await route.abort();
    });
    await page.locator('#obSend').click();
    await expect.poll(() => dropped).toBe(true);
    await expect(page.locator('#outbox')).toContainText(/Saved on host|Waiting for the agent/i, {
      timeout: 8500,
    });
    const work = run('poll', '--review', review, '--owner', 'test', '--timeout-ms', '500');
    expect(work.items.length).toBe(3);
    const answer = work.items.find((x: any) => x.body.kind === 'answer');
    expect(answer.body.note).toBe('Show five');
    expect(work.items.find((x: any) => x.body.kind === 'annotation').body.anchor.frame).toBe('demo');
    run('ack', '--handle', work.handle, '--item', answer.id + ':1');
    run('reply', '--handle', work.handle, '--agent-reply', 'I received your batch.');
    expect(run('resume', '--review', review).items.length).toBe(3);
    const responseFile = join(root, 'reply.json');
    writeFileSync(
      responseFile,
      JSON.stringify({ text: 'Kept five.', items: [{ id: answer.id, version: 2, outcome: 'answered' }] }),
    );
    run('reply', '--handle', work.handle, '--input', responseFile);
    expect(run('resume', '--review', review).items.length).toBe(2);
    const conversation = page.locator('#outbox').getByRole('button', { name: /Conversation/ });
    await expect(conversation).toContainText('2 unread');
    await page.route(
      '**/transcript?*',
      (route) =>
        route.fulfill({
          status: 503,
          json: { code: 'service', message: 'History is unavailable.', retryable: true },
        }),
      { times: 1 },
    );
    await conversation.click();
    await expect(page.locator('#outbox')).toContainText('History is unavailable.');
    const markRead = page.getByRole('button', { name: 'Mark as read' });
    await expect(markRead).toHaveCount(0);
    await conversation.click();
    await conversation.click();
    await expect(markRead).toBeVisible();
    const next = JSON.parse(readFileSync(file, 'utf8'));
    next.summary = 'History retained.';
    writeFileSync(file, JSON.stringify(next));
    const revised = run('revise', '--base', '1', '--handle', work.handle, '--', file);
    expect(revised.revision).toBe(2);
    await expect(page.locator('#revision')).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    if (server.exitCode === null) server.kill('SIGTERM');
    await exited;
    rmSync(root, { recursive: true, force: true });
  }
});

test('diagram and screenshot queue survive reload and final send', async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), 'ps-b-'));
  const { startHost } = await import('../../packages/host/src/index.ts');
  const home = join(root, 'state');
  const fs = await import('node:fs');
  fs.mkdirSync(home, { mode: 0o700 });
  const host = await startHost({ root: home, port: 0 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const packet = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
    const libraries = join(home, 'excalidraw-libraries');
    fs.mkdirSync(libraries);
    writeFileSync(
      join(libraries, 'infra.excalidrawlib'),
      JSON.stringify({
        type: 'excalidrawlib',
        libraryItems: [
          { name: 'Server', elements: [{ id: 's1', type: 'ellipse', x: 0, y: 0, width: 20, height: 20 }] },
        ],
      }),
    );
    packet.documents[0].blocks[1] = {
      kind: 'diagram',
      id: 'flow',
      source: 'flowchart LR\n  A[Send] --> B[Receipt]\n%% lavish-icon A infra/Server',
      alt: 'Delivery flow',
    };
    packet.questions = [];
    packet.assets = [];
    const path = join(root, 'test.json');
    writeFileSync(path, JSON.stringify(packet));
    const { url, review } = await host.invoke('open', { path, workspace: root, watch: false });
    await page.goto(url);
    const board = page.locator('.board');
    await expect(board).toBeVisible();
    await expect(board.getByText('Edit board')).toBeEnabled({ timeout: 9000 });
    const saved = page.waitForRequest((r) => r.method() === 'PUT' && r.url().endsWith('/boards/flow'));
    await board.getByText('Edit board').click();
    await expect(board.getByText('Done editing')).toBeVisible();
    await board.getByText('Queue feedback').click();
    expect((await saved).postDataJSON().base.scene.elements).toContainEqual(
      expect.objectContaining({ type: 'ellipse', width: 20, height: 20 }),
    );
    await expect(page.locator('#obCount')).toHaveText('1');
    await page.locator('#outboxBtn').click();
    await page
      .locator('#obCompose input[type=file]')
      .setInputFiles('prototype/directions/assets/replays/elsie-1.png');
    await expect(page.locator('#obCount')).toHaveText('2');
    await page.reload();
    await expect(page.locator('#obCount')).toHaveText('2');
    await page.locator('#outboxBtn').click();
    await page.getByText('Send & End…').click();
    await page.getByRole('button', { name: 'Send & End', exact: true }).click();
    await expect.poll(async () => (await host.invoke('status', { review })).closed).toBe('owner');
    const items = (await host.invoke('resume', { review })).items;
    expect(items.length).toBe(2);
    expect(items.map((i: any) => i.body.kind).sort()).toEqual(['board', 'message']);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});
