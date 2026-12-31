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
      readFileSync('tests/fixtures/modal.html', 'utf8') +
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
    await expect(row.locator('.q-h')).toHaveAttribute('aria-expanded', 'false');
    await row.locator('.q-h').click();
    await expect(row.locator('textarea')).toHaveValue('Show three');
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
    next.documents[0].blocks[0].markdown = 'Keep five previous revisions.';
    writeFileSync(file, JSON.stringify(next));
    const revised = run('revise', '--base', '1', '--handle', work.handle, '--', file);
    expect(revised.revision).toBe(2);
    await expect(page.locator('#revision')).toBeVisible();
    await page.locator('#obClose').click();
    await page.locator('#revision').selectOption('2');
    await expect(page.locator('#block-history')).toContainText('Keep five previous revisions.');
    if (phone && (await page.locator('#sheetBar').isVisible())) await page.locator('#sheetBar').click();
    const later = page.locator('[data-g="later"]');
    if ((await later.getAttribute('aria-expanded')) === 'false') await later.click();
    const approval = page.locator('[data-question="approve"]');
    if ((await approval.locator('.q-h').getAttribute('aria-expanded')) === 'false')
      await approval.locator('.q-h').click();
    await expect(approval.getByRole('button', { name: 'Approve…' })).toBeEnabled();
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
    await expect(board.locator('.board-svg')).toBeVisible({ timeout: 9000 });
    await expect(board.locator('.board-canvas')).toHaveCount(0);
    await expect(board.getByText('Edit board')).toBeEnabled({ timeout: 9000 });
    const saved = page.waitForRequest((r) => r.method() === 'PUT' && r.url().endsWith('/boards/flow'));
    await board.getByText('Edit board').click();
    await expect(board.getByText('Done editing')).toBeVisible({ timeout: 9000 });
    await expect(board.locator('.board-canvas')).toBeVisible();
    await board.getByText('Queue feedback').click();
    expect((await saved).postDataJSON().base.scene.elements).toContainEqual(
      expect.objectContaining({ type: 'ellipse', width: 20, height: 20 }),
    );
    await expect(page.locator('#obCount')).toHaveText('1');
    await page.locator('#outboxBtn').click();
    await page.locator('#obCompose input[type=file]').setInputFiles('tests/fixtures/sample-wide.png');
    await expect(page.locator('#obCount')).toHaveText('2');
    await page.reload();
    await expect(page.locator('#obCount')).toHaveText('2');
    await page.locator('#outboxBtn').click();
    await expect(page.getByText('Send & End…')).toHaveCount(0);
    await page.locator('#obSend').click();
    await expect(page.locator('[data-receipt="host"]')).toBeVisible();
    await expect(page.locator('#obCount')).toHaveCount(0);
    await page.getByText('End review…').click();
    await page.getByRole('button', { name: 'End without sending', exact: true }).click();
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

test('CJK whiteboard avoids Xiaolai font requests and pruned Mermaid diagrams fail cleanly', async ({
  page,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'ps-b-'));
  const { startHost } = await import('../../packages/host/src/index.ts');
  const home = join(root, 'state');
  const fs = await import('node:fs');
  fs.mkdirSync(home, { mode: 0o700 });
  const host = await startHost({ root: home, port: 0 });
  const errors: string[] = [];
  const badResponses: string[] = [];
  const xiaolaiRequests: string[] = [];
  const externalRequests: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (req) => {
    const reqUrl = req.url();
    if (/xiaolai/i.test(reqUrl)) xiaolaiRequests.push(reqUrl);
    if (/^https?:\/\//i.test(reqUrl) && !reqUrl.startsWith('http://127.0.0.1:'))
      externalRequests.push(reqUrl);
  });
  page.on('response', (res) => {
    const resUrl = res.url();
    if (res.status() >= 400 && !/\/v1\/reviews\/[^/]+\/boards\//.test(resUrl)) {
      badResponses.push(`${res.status()} ${resUrl}`);
    }
  });
  try {
    const packet = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
    packet.documents[0].blocks = [
      {
        kind: 'diagram',
        id: 'cjk-flow',
        source: 'flowchart LR\n  A["设计 Review\\nLine two"] --> B["发布<br/>Ship"]',
        alt: 'CJK delivery flow',
      },
      {
        kind: 'diagram',
        id: 'pruned-mindmap',
        source: 'mindmap\n  root((Excluded))',
        alt: 'Pruned mindmap',
      },
    ];
    packet.questions = [];
    packet.assets = [];
    const path = join(root, 'test.json');
    writeFileSync(path, JSON.stringify(packet));
    const { url } = await host.invoke('open', { path, workspace: root, watch: false });
    await page.goto(url);

    const boards = page.locator('.board');
    const cjkBoard = boards.nth(0);
    await expect(cjkBoard.locator('.board-svg')).toBeVisible({ timeout: 9000 });
    // A broken image still counts as visible, so check that multi-line labels decoded.
    await expect
      .poll(() => cjkBoard.locator('.board-svg').evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
    await cjkBoard.getByText('Edit board').click();
    await expect(cjkBoard.getByText('Done editing')).toBeVisible({ timeout: 9000 });
    await cjkBoard.getByText('Queue feedback').click();
    await expect(page.locator('#obCount')).toHaveText('1');

    const prunedBoard = boards.nth(1);
    await expect(prunedBoard).toContainText('not bundled in Proofsheet', { timeout: 9000 });

    expect(xiaolaiRequests).toEqual([]);
    expect(externalRequests).toEqual([]);
    expect(badResponses).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('Press-Room Proof Stamp gate avoids duplicate copy and typing in Outbox message never flickers Send', async ({
  context,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'ps-gf-'));
  const { startHost } = await import('../../packages/host/src/index.ts');
  const { mkdirSync } = await import('node:fs');
  const home = join(root, 'state');
  mkdirSync(home, { mode: 0o700 });
  const host = await startHost({ root: home, port: 0 });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const packet = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
    packet.documents[0].blocks = [packet.documents[0].blocks[0]];
    packet.assets = [];
    const path = join(root, 'test.json');
    writeFileSync(path, JSON.stringify(packet));
    const { url, review } = await host.invoke('open', { path, workspace: root, watch: false });

    // 1. Open valid session, type into Outbox message, and verify #obSend never disables or drops message text.
    await page.goto(url);
    await page.locator('#outboxBtn').click();
    await page.evaluate(() => {
      const w = window as unknown as { __flickers: string[] };
      w.__flickers = [];
      const sum = document.getElementById('obSum')!;
      const btn = document.getElementById('obSend') as HTMLButtonElement;
      const obs = new MutationObserver(() => {
        if (sum.textContent?.includes('Saving on this device')) w.__flickers.push(`sum:${sum.textContent}`);
        const msg = (document.getElementById('obMsg') as HTMLTextAreaElement).value.trim();
        if (msg && btn.disabled) w.__flickers.push('btn:disabled');
      });
      obs.observe(sum, { childList: true, characterData: true, subtree: true });
      obs.observe(btn, { attributes: true, attributeFilter: ['disabled'] });
    });
    await page.locator('#obMsg').pressSequentially('Checking zero flicker on every keystroke', { delay: 15 });
    await expect(page.locator('#obSum')).toHaveText('Sends your message.');
    await expect(page.locator('#obSend')).toBeEnabled();
    expect(await page.evaluate(() => (window as unknown as { __flickers: string[] }).__flickers)).toEqual([]);

    // 1b. Submit the message and verify live Waiting -> Agent working -> Agent replied indicators.
    await page.locator('#obSend').click();
    await expect(page.locator('#outboxBtn')).toHaveAttribute('data-s', 'waiting');
    await expect(page.locator('#activityPill')).toContainText(/waiting for agent/i);

    const { lease } = await host.invoke('claim', { review, owner: 'test-agent' });
    const resumed = await host.invoke('resume', { review });
    await expect(page.locator('#outboxBtn')).toHaveAttribute('data-s', 'working', { timeout: 5000 });
    await expect(page.locator('#activityPill')).toContainText(/Agent working/i);

    const item = resumed.items[0];
    const acked = await host.invoke('ack', {
      review,
      lease,
      operationId: 'op-ack-1',
      items: [{ id: item.id, version: item.version }],
    });
    await host.invoke('release', { review, lease });
    await expect(page.locator('#outboxBtn')).toHaveAttribute('data-s', 'waiting');
    await expect(page.locator('#activityPill')).toContainText(/waiting for agent/i);
    await expect(page.locator('.ob-presence')).toHaveCount(0);
    const { lease: nextLease } = await host.invoke('claim', { review, owner: 'next-agent' });
    await expect(page.locator('#outboxBtn')).toHaveAttribute('data-s', 'working');
    await host.invoke('reply', {
      review,
      lease: nextLease,
      operationId: 'op-reply-1',
      input: {
        text: 'Handled your message.',
        items: [{ id: item.id, version: acked.items[0].version, outcome: 'answered' }],
      },
    });
    await host.invoke('release', { review, lease: nextLease });
    await expect(page.locator('#outboxBtn')).toHaveAttribute('data-s', 'replied', { timeout: 5000 });
    await expect(page.locator('#activityPill')).toContainText(/Agent replied/i);
    await expect(page.locator('details[data-section="sent-history"]')).toBeVisible();
    await expect(page.locator('details[data-section="sent-history"]')).not.toHaveAttribute('open', '');

    // 2. Open the already-spent single-use link in another browser and verify the Press-Room Proof Stamp gate.
    const elsewhere = await context.browser()!.newContext({ viewport: page.viewportSize() });
    const gatePage = await elsewhere.newPage();
    await gatePage.goto(url);
    const sheet = gatePage.locator('.gate-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('.gate-stamp')).toHaveText('Link Already Used');
    const text = (await sheet.textContent()) ?? '';
    expect(text.match(/ask your agent for a fresh link/gi)?.length ?? 0).toBe(1);
    await expect(sheet.getByRole('button', { name: 'Copy message for agent' })).toBeVisible();
    await expect(sheet.locator('.gate-cmd code')).toHaveText(`proofsheet link --review ${review}`);
    await gatePage.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined });
    });
    await sheet.getByRole('button', { name: 'Copy message for agent' }).click();
    await expect(sheet.getByRole('status')).toContainText(
      `Issue a fresh Proofsheet sign-in link for review ${review}`,
    );
    await expect(sheet).not.toContainText('Copied to clipboard');
    await elsewhere.close();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('multi-prototype tab shows count badge, dropdown selector, expanded frame, and sandboxed new tab', async ({
  context,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'ps-proto-'));
  const { startHost } = await import('../../packages/host/src/index.ts');
  const { mkdirSync } = await import('node:fs');
  const home = join(root, 'state');
  mkdirSync(home, { mode: 0o700 });
  const host = await startHost({ root: home, port: 0 });
  const page = await context.newPage();
  await page.setViewportSize({ width: 1400, height: 960 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    writeFileSync(
      join(root, 'p1.html'),
      '<!doctype html><html><body><h1 id="h">First Proto</h1></body></html>',
    );
    writeFileSync(
      join(root, 'p2.html'),
      `<!doctype html><html><body><h1 id="h">Second Proto</h1>
       <script>
         const heading = document.getElementById('h');
         heading.dataset.origin = window.origin;
         try {
           void parent.document;
           heading.dataset.parent = 'accessible';
         } catch (error) {
           heading.dataset.parent = error.name;
         }
       </script></body></html>`,
    );
    const packet = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
    packet.documents[0].blocks = [
      packet.documents[0].blocks[0],
      {
        id: 'proto-1',
        kind: 'preview',
        title: 'Alpha Prototype with a long descriptive title',
        asset: 'a1',
        resources: [],
      },
      { id: 'proto-2', kind: 'preview', title: 'Beta Prototype', asset: 'a2', resources: [] },
    ];
    packet.assets = [
      { id: 'a1', path: 'p1.html', mediaType: 'text/html' },
      { id: 'a2', path: 'p2.html', mediaType: 'text/html' },
    ];
    packet.questions = [];
    const path = join(root, 'test.json');
    writeFileSync(path, JSON.stringify(packet));
    const { url } = await host.invoke('open', { path, workspace: root, watch: false });

    await page.goto(url);
    await expect(page.locator('#tocBtn')).toBeVisible();
    const protoTab = page.locator('[data-surface="prototype"]');
    await expect(protoTab.locator('.tab-n')).toHaveText('2');
    await protoTab.click();

    // Floating Document Contents button must stay hidden on the Prototype tab (no overlap).
    await expect(page.locator('#tocBtn')).toHaveCount(0);
    // Prototype switcher lives directly under the Prototype tab in the top navbar.
    const menu = page.locator('#protoMenu');
    await expect(menu).toBeVisible();
    const tabBox = await protoTab.boundingBox();
    const menuBox = await menu.boundingBox();
    expect(tabBox && menuBox && menuBox.y >= tabBox.y + tabBox.height - 2).toBe(true);
    await expect(menu.locator('[data-proto-option="proto-1"]')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#view-prototype iframe').contentFrame().locator('#h')).toHaveText(
      'First Proto',
    );

    // Frame should expand beyond the old 620px cap on a 960px tall desktop viewport.
    const box = await page.locator('#view-prototype .frame').boundingBox();
    expect(box && box.height).toBeGreaterThan(700);

    await menu.locator('[data-proto-option="proto-2"]').click();
    await expect(menu).toHaveCount(0);
    await expect(page.locator('#view-prototype iframe').contentFrame().locator('#h')).toHaveText(
      'Second Proto',
    );

    // Re-opening from the active Prototype tab shows the current selection and closes on Escape.
    await protoTab.click();
    await expect(menu.locator('[data-proto-option="proto-2"]')).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    // Open in new tab uses a script-free wrapper with a sandboxed opaque iframe.
    const [popup] = await Promise.all([
      context.waitForEvent('page'),
      page.locator('[data-action="open-preview-tab"]').click(),
    ]);
    await popup.waitForLoadState('domcontentloaded');
    const inner = popup.locator('iframe');
    await expect(inner).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(inner.contentFrame().locator('#h')).toHaveText('Second Proto');
    await expect(inner.contentFrame().locator('#h')).toHaveAttribute('data-origin', 'null');
    await expect(inner.contentFrame().locator('#h')).toHaveAttribute('data-parent', 'SecurityError');
    await expect(popup.locator('script')).toHaveCount(0);
    expect(await popup.evaluate(() => window.opener === null && document.referrer === '')).toBe(true);
    await popup.close();
    await page.locator('#annotate').click();
    await protoTab.click();
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitemradio').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(protoTab).toBeFocused();
    await expect(page.locator('#annotate')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#annotate').click();

    await protoTab.click();
    await page.locator('#example').click();
    await expect(menu).toHaveCount(0);
    await protoTab.click();
    await page
      .locator('#view-prototype iframe')
      .contentFrame()
      .locator('#h')
      .click({ position: { x: 10, y: 10 } });
    await expect(menu).toHaveCount(0);

    await page.locator('[data-surface="document"]').click();
    const contents = page.locator('#tocBtn');
    await contents.click();
    const buttonBox = await contents.boundingBox();
    const tocBox = await page.locator('#toc').boundingBox();
    expect(buttonBox && tocBox && Math.abs(tocBox.y - buttonBox.y - buttonBox.height - 6)).toBeLessThan(2);
    await page.keyboard.press('Escape');
    await expect(page.locator('#toc')).toBeHidden();

    await page.setViewportSize({ width: 320, height: 480 });
    await protoTab.click();
    await expect(menu).toBeInViewport({ ratio: 1 });
    await menu.getByRole('menuitemradio').last().click();
    await expect(menu).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('Contents marks one current entry across documents, headings and jumps', async ({ context }) => {
  const root = mkdtempSync(join(tmpdir(), 'ps-toc-'));
  const { startHost } = await import('../../packages/host/src/index.ts');
  const { mkdirSync } = await import('node:fs');
  const home = join(root, 'state');
  mkdirSync(home, { mode: 0o700 });
  const host = await startHost({ root: home, port: 0 });
  const page = await context.newPage();
  try {
    const packet = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
    const long = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}.`).join('\n\n');
    const prose = (id: string, markdown: string) => ({ id, kind: 'prose', markdown });
    const preview = packet.documents[0].blocks[1];
    writeFileSync(join(root, 'modal.html'), '<p>Prototype</p>');
    packet.questions = [];
    packet.documents = [
      { id: 'one', title: 'One', sources: [], blocks: [preview, prose('one-text', long)] },
      {
        id: 'two',
        title: 'Two',
        sources: [],
        blocks: [
          prose('two-text', long),
          { id: 'two-detail', kind: 'heading', level: 2, title: 'Two detail' },
          prose('two-more', long),
        ],
      },
      // Too short to reach the top of the reading area.
      { id: 'three', title: 'Three', sources: [], blocks: [prose('three-text', 'Short.')] },
      { id: 'four', title: 'Four', sources: [], blocks: [prose('four-text', 'Short.')] },
    ];
    const path = join(root, 'test.json');
    writeFileSync(path, JSON.stringify(packet));
    const { url } = await host.invoke('open', { path, workspace: root, watch: false });
    await page.goto(url);

    const button = page.locator('#tocBtn');
    const current = page.locator('#toc button[aria-current]');
    await button.click();
    await expect(current).toHaveText(['One']);
    for (const name of ['Two', 'Two detail', 'Three', 'Four', 'One']) {
      await page.locator('#toc').getByRole('button', { name, exact: true }).click();
      await expect(page.locator('#toc')).toBeHidden();
      await button.click();
      await expect(current).toHaveText([name]);
    }

    // Reading on without a jump follows the page, and the end of the page is the last entry.
    const scroll = (top: number) =>
      page.locator('#view-document').evaluate((el, y) => el.scrollTo(0, y), top);
    await scroll(200);
    await expect(current).toHaveText(['One']);
    await scroll(1_000_000);
    await expect(current).toHaveText(['Four']);

    // A single document has no separate title above its first heading.
    packet.key = 'heading-first';
    packet.assets = [];
    packet.documents = [packet.documents[1]];
    packet.documents[0].blocks.shift();
    const single = join(root, 'single.json');
    writeFileSync(single, JSON.stringify(packet));
    await page.goto((await host.invoke('open', { path: single, workspace: root, watch: false })).url);
    await button.click();
    await expect(current).toHaveText(['Two']);
    await page.locator('#toc').getByText('Two detail').click();
    await button.click();
    await expect(current).toHaveText(['Two detail']);
    await page.locator('#toc').getByText('Two', { exact: true }).click();
    await button.click();
    await expect(current).toHaveText(['Two']);
    await scroll(300);
    await expect(current).toHaveText(['Two detail']);
  } finally {
    await page.close();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('Markdown tables and nested lists survive re-renders without duplication, and Queue answer auto-advances', async ({
  context,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'ps-md-adv-'));
  const { startHost } = await import('../../packages/host/src/index.ts');
  const { mkdirSync } = await import('node:fs');
  const home = join(root, 'state');
  mkdirSync(home, { mode: 0o700 });
  const host = await startHost({ root: home, port: 0 });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const packet = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
    packet.assets = [];
    packet.documents = [
      {
        id: 'doc',
        title: 'Rendering & Questions',
        sources: [],
        blocks: [
          {
            id: 'prose-md',
            kind: 'prose',
            markdown: [
              '### Contract table',
              '',
              '| Principal | Action | Scope | Enforcement |',
              '| --- | --- | --- | --- |',
              '| CLI | `open --bind-source` | Single epoch | Fail-closed IPC |',
              '| Browser | `POST /reconnect` | Active review | Fixed message |',
              '',
              '- **Verified live `orca agent show` envelope:** matches.',
              '- **Caught two gaps:**',
              '  1. **Scratch-dir mismatch:** `source.workspaceId` vs `ORCA_CHAT_SCRATCH_DIR`',
              '  2. **Terminal routing:** `orca orchestration send`',
              '- **Checked quoting:** safe.',
            ].join('\n'),
          },
        ],
      },
    ];
    packet.questions = [
      {
        id: 'Q1',
        kind: 'single',
        prompt: 'First blocking question',
        why: 'Need answer 1',
        context: 'prose-md',
        required: true,
        custom: false,
        options: [
          { value: 'a', label: 'Option A', consequence: 'Picks A' },
          { value: 'a2', label: 'Option A2', consequence: 'Picks A2' },
        ],
      },
      {
        id: 'Q2',
        kind: 'single',
        prompt: 'Second blocking question',
        why: 'Need answer 2',
        context: 'prose-md',
        required: true,
        custom: false,
        options: [
          { value: 'b', label: 'Option B', consequence: 'Picks B' },
          { value: 'b2', label: 'Option B2', consequence: 'Picks B2' },
        ],
      },
      {
        id: 'Q3',
        kind: 'single',
        prompt: 'Optional later question',
        why: 'Can wait',
        context: 'prose-md',
        required: false,
        custom: false,
        options: [
          { value: 'c', label: 'Option C', consequence: 'Picks C' },
          { value: 'c2', label: 'Option C2', consequence: 'Picks C2' },
        ],
      },
    ];
    const path = join(root, 'test.json');
    writeFileSync(path, JSON.stringify(packet));
    const { url } = await host.invoke('open', { path, workspace: root, watch: false });

    await page.goto(url);
    const block = page.locator('[data-block="prose-md"]');
    // Real GFM table rendered with 4 columns and wide breakout wrapper; zero raw pipe delimiters.
    await expect(block.locator('.md-table-wrap.wide table.md-table')).toBeVisible();
    await expect(block.locator('table.md-table thead th')).toHaveCount(4);
    await expect(block.locator('table.md-table tbody tr')).toHaveCount(2);
    await expect(block.locator('table.md-table tbody td[data-l="Principal"]').first()).toBeVisible();
    await expect(block).not.toContainText('| --- |');

    // Nested mixed list with bold+inline-code rendered cleanly.
    await expect(block.locator('ul.md-list ol.md-list li')).toHaveCount(2);
    await expect(block.locator('b code').first()).toHaveText('orca agent show');

    // Queue Q1 -> automatically collapses Q1 and opens Q2!
    if ((page.viewportSize()?.width ?? 1280) < 761 && (await page.locator('#sheetBar').isVisible())) {
      await page.locator('#sheetBar').click();
    }
    const q1 = page.locator('[data-question="Q1"]');
    const q2 = page.locator('[data-question="Q2"]');
    const q3 = page.locator('[data-question="Q3"]');
    if (!(await q1.locator('input[type=radio]').first().isVisible())) await q1.locator('.q-h').click();
    await q1.locator('input[type=radio]').first().check();
    await q1.locator('[data-action="queue"]').click();
    await expect(q1.locator('.q-b')).toHaveCount(0);
    await expect(q2.locator('.q-b')).toBeVisible();

    // Queue Q2 -> automatically collapses Q2, expands Can wait, and opens Q3!
    await q2.locator('input[type=radio]').first().check();
    await q2.locator('[data-action="queue"]').click();
    await expect(q2.locator('.q-b')).toHaveCount(0);
    await expect(q3.locator('.q-b')).toBeVisible();

    // Queue Q3 -> collapses cleanly with no active question left open.
    await q3.locator('input[type=radio]').first().check();
    await q3.locator('[data-action="queue"]').click();
    await expect(q3.locator('.q-b')).toHaveCount(0);

    // After multiple React re-renders, verify zero duplicate-key DOM corruption in the nested list!
    const text = (await block.textContent()) ?? '';
    expect(text.match(/Scratch-dir mismatch/g)?.length).toBe(1);
    expect(text.match(/Terminal routing/g)?.length).toBe(1);
    expect(text.match(/Checked quoting/g)?.length).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('Outbox auto-notify toggle automatically requests verified pickup on Send and respects opt-out', async ({
  context,
}) => {
  const { chmodSync, mkdirSync, realpathSync } = await import('node:fs');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ps-autonotify-')));
  const home = join(root, 'state');
  const work = join(root, 'work');
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(work, { mode: 0o700 });
  const logFile = join(root, 'orca-send.log');
  const fakeOrca = join(root, 'fake-orca');
  writeFileSync(
    fakeOrca,
    `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'agent' && args[1] === 'show') {
  console.log(JSON.stringify({
    ok: true,
    result: {
      orcaSessionId: 'sess-demo',
      kind: 'chat',
      places: [{
        orcaSessionId: 'sess-demo',
        kind: 'chat',
        hostId: 'local',
        worktreeId: 'wt-1::' + ${JSON.stringify(work)},
        paneKey: 'pane-1',
        title: 'Harbor review thread'
      }]
    },
    _meta: { runtimeId: 'rt-1' }
  }));
} else if (args[0] === 'agent' && args[1] === 'send') {
  fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + '\\n');
  console.log(JSON.stringify({ ok: true, result: { requestId: 'req-42' } }));
} else {
  process.exit(1);
}
`,
    { mode: 0o700 },
  );
  chmodSync(fakeOrca, 0o700);

  const { startHost } = await import('../../packages/host/src/index.ts');
  const host = await startHost({
    root: home,
    port: 0,
    pickup: { hostId: 'mini', orca: { bin: fakeOrca } },
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const packet = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
    packet.documents[0].blocks = [packet.documents[0].blocks[0]];
    packet.assets = [];
    const file = join(work, 'test.json');
    writeFileSync(file, JSON.stringify(packet));
    const { url, review } = await host.invoke('open', {
      path: file,
      workspace: work,
      watch: false,
      bindSource: 'orca',
      caller: { orca: { conversationId: 'sess-demo' }, workspace: work },
    });

    await page.goto(url);
    await page.locator('#outboxBtn').click();
    const toggle = page.locator('.ob-notify input[type="checkbox"]');
    await expect(toggle).toBeVisible();
    await expect(toggle).toBeChecked();
    await expect(page.locator('.ob-notify')).toContainText('Harbor review thread');
    await expect(page.locator('.ob-unlinked')).toHaveCount(0);

    // A new binding issued during Send needs fresh confirmation even for the same label.
    let requests = 0;
    page.on('request', (request) => {
      if (request.url().endsWith('/reconnect')) requests++;
    });
    await page.route(
      '**/batches',
      async (route) => {
        await host.invoke('unbind', { review });
        await host.invoke('open', {
          path: file,
          workspace: work,
          watch: false,
          grant: false,
          bindSource: 'orca',
          caller: { orca: { conversationId: 'sess-demo' }, workspace: work },
        });
        await route.continue();
      },
      { times: 1 },
    );
    await page.locator('#obMsg').fill('Pending across a binding change');
    await page.locator('#obSend').click();
    await expect(page.locator('#outbox [data-batch]')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Reconnect to original source' })).toBeVisible();
    expect(requests).toBe(0);

    // Without a link, the page says so before the next Send.
    await host.invoke('unbind', { review });
    await page.reload();
    if (!(await page.locator('#obMsg').isVisible())) await page.locator('#outboxBtn').click();
    await expect(page.locator('.ob-unlinked')).toContainText('No chat is linked to this review.');
    await expect(page.locator('.ob-notify')).toHaveCount(0);
    await host.invoke('open', {
      path: file,
      workspace: work,
      watch: false,
      grant: false,
      bindSource: 'orca',
      caller: { orca: { conversationId: 'sess-demo' }, workspace: work },
    });
    await page.reload();
    if (!(await page.locator('#obMsg').isVisible())) await page.locator('#outboxBtn').click();
    await expect(page.locator('.ob-notify')).toBeVisible();

    const { lease } = await host.invoke('claim', { review, owner: 'listener' });
    await expect(page.locator('#activityPill')).toContainText(/Agent working/i);
    await page.locator('#obMsg').fill('Listener is active');
    await page.locator('#obSend').click();
    await expect(page.locator('#outbox [data-batch]')).toHaveCount(2);
    await expect(page.locator('#outbox [data-batch]').first()).toContainText('Waiting for the agent');
    await expect(page.locator('#obMsg')).toHaveValue('');
    expect(requests).toBe(0);
    // Send decides on pickup after a final refresh the page does not show. Were the listener released
    // first, that Send would rightly notify the chat. Reloading ends it, so only the button remains.
    await page.reload();
    await page.locator('#outboxBtn').click();
    await expect(toggle).toBeChecked();
    await expect(page.locator('#outbox [data-batch]')).toHaveCount(2);
    await expect(page.locator('#activityPill')).toContainText(/Agent working/i);
    await host.invoke('release', { review, lease });
    await expect(page.getByRole('button', { name: 'Reconnect to original source' })).toBeVisible();
    expect(requests).toBe(0);

    // A timer can recover a lost receipt, but must never initiate pickup.
    await page.route(
      '**/batches',
      async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.abort();
      },
      { times: 1 },
    );
    await page.locator('#obMsg').fill('Recover my receipt only');
    await page.locator('#obSend').click();
    await expect(page.locator('#outbox [data-batch]')).toHaveCount(3, { timeout: 8500 });
    await expect(page.locator('#outbox [data-pending]')).toHaveCount(0, { timeout: 8500 });
    await expect(page.getByRole('button', { name: 'Reconnect to original source' })).toBeVisible();
    expect(requests).toBe(0);

    // 1. Uncheck toggle -> Send commits batch WITHOUT firing automatic pickup!
    await toggle.uncheck();
    await page.locator('#obMsg').fill('First note without auto-notify');
    await page.locator('#obSend').click();
    await expect(page.locator('#outbox [data-batch]')).toHaveCount(4);
    await expect(page.locator('#outbox')).toContainText(/Saved on host/i, { timeout: 6000 });
    await expect(page.getByRole('button', { name: 'Reconnect to original source' })).toBeVisible();
    expect(readFileSync(fakeOrca, 'utf8').length).toBeGreaterThan(0);
    await expect
      .poll(() => {
        try {
          return readFileSync(logFile, 'utf8');
        } catch {
          return '';
        }
      })
      .toBe('');

    // 2. Re-check toggle -> Send commits batch AND automatically dispatches fixed Orca send!
    await toggle.check();
    await page.locator('#obMsg').fill('Second note with auto-notify');
    await page.locator('#obSend').click();
    await expect(page.locator('#outbox [data-batch]')).toHaveCount(5);
    await expect(page.locator('#activityPill')).toContainText(/Pickup requested/i, { timeout: 6000 });
    const logged = readFileSync(logFile, 'utf8').trim().split('\n');
    expect(logged.length).toBe(1);
    const argv = JSON.parse(logged[0]!) as string[];
    expect(argv).not.toContain('--now');
    expect(argv.join(' ')).toContain(`Resume Proofsheet review ${review}`);
    expect(argv.join(' ')).not.toContain('Second note with auto-notify');
    await toggle.uncheck();
    await page.locator('#obMsg').fill('No pickup for this batch');
    await page.locator('#obSend').click();
    await expect(page.locator('#outbox [data-batch]')).toHaveCount(6);
    await expect(page.locator('#activityPill')).toContainText(/Sent · waiting for agent/);
    expect(requests).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});
