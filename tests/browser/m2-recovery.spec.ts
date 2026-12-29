// M2 browser proofs: F01 (dropped send, tab close + clean tab re-pair, zero credentials
// in IndexedDB, restart same serviceId, replacement store at same origin) and browser parking.
import { test, expect } from '@playwright/test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { restoreBackup } from '../../packages/host/src/store/maintenance.ts';
import { startHost } from '../../packages/host/src/index.ts';

test('F01: dropped send, clean tab re-pair, zero credentials in IndexedDB, restart and replacement store at same origin', async ({
  context,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'ps-f01-'));
  const home1 = join(root, 'store1');
  const home2 = join(root, 'store2');
  const work = join(root, 'work');
  mkdirSync(home1, { mode: 0o700 });
  mkdirSync(home2, { mode: 0o700 });
  mkdirSync(work, { mode: 0o700 });

  const file = join(work, 'review.json');
  const pkt = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
  writeFileSync(file, JSON.stringify(pkt));
  copyFileSync('tests/fixtures/modal.html', join(work, 'modal.html'));

  let host = await startHost({ root: home1, port: 0 });
  const port = host.port;
  const page1 = await context.newPage();
  const errors: string[] = [];
  page1.on('pageerror', (e) => errors.push(e.message));

  try {
    const opened = await host.invoke('open', { workspace: work, path: file, watch: false });
    const backup = join(root, 'empty-history');
    await host.invoke('backup', { out: backup });
    const preview = restoreBackup(backup, home2, { rotateIdentity: true });
    const replacement = restoreBackup(backup, home2, { rotateIdentity: true, confirm: preview.confirmation });
    expect(replacement.serviceId).not.toBe(preview.serviceId);
    await page1.goto(opened.url);
    await expect(page1.locator('#doc h1')).toHaveText('History policy');

    const phone = page1.viewportSize()!.width < 761;
    const ensureSheet = async (p: typeof page1) => {
      if (phone && (await p.locator('#sheetBar').isVisible())) await p.locator('#sheetBar').click();
    };
    await ensureSheet(page1);
    const row = page1.locator('[data-question="Q7"]');
    if (!(await row.locator('textarea').isVisible())) await row.locator('.q-h').click();
    await row.locator('input[type=radio]').first().check();
    await row.locator('textarea').fill('Keep five across restarts');
    await row.locator('[data-action=queue]').click();

    // Open Outbox and drop the first POST /batches response after host commits.
    await page1.locator('#outboxBtn').click();
    let dropped = false;
    await page1.route('**/batches', async (route) => {
      if (!dropped) {
        const res = await route.fetch();
        expect(res.status()).toBe(200);
        dropped = true;
        await route.abort();
      } else {
        await route.continue();
      }
    });
    await page1.locator('#obSend').click();
    await expect.poll(() => dropped).toBe(true);

    // Reload the SAME tab -> recovers the exact receipt from the host!
    await page1.unroute('**/batches');
    await page1.reload();
    await page1.locator('#outboxBtn').click();
    await expect(page1.locator('#outbox')).toContainText(/Saved on host/i, { timeout: 8500 });

    // Also leave an unsent draft in store1 to prove a replacement store at the same origin never inherits it!
    await page1.locator('#obClose').click();
    await ensureSheet(page1);
    const settledBtn = page1.locator('[data-g="settled"]');
    if ((await settledBtn.isVisible()) && (await settledBtn.getAttribute('aria-expanded')) === 'false')
      await settledBtn.click();
    if (!(await row.locator('textarea').isVisible())) await row.locator('.q-h').click();
    const draft = 'x'.repeat(3999) + '🚀Store-1 local draft only';
    await row.locator('textarea').fill(draft);
    await expect(row.locator('textarea')).toHaveValue(draft);
    // Wait briefly for IndexedDB write
    await page1.waitForTimeout(250);

    // Verify ZERO credentials exist anywhere in IndexedDB!
    const idbDump = await page1.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('proofsheet', 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction('kv', 'readonly');
      const store = tx.objectStore('kv');
      const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
        const r = store.getAllKeys();
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const vals = await new Promise<unknown[]>((resolve, reject) => {
        const r = store.getAll();
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      db.close();
      return JSON.stringify({ keys, vals });
    });
    expect(idbDump).not.toContain('bearer');
    expect(idbDump).not.toContain('requestToken');
    expect(idbDump).not.toContain('#grant=');

    // Close tab -> restart service on SAME store & port -> open clean tab in same profile -> pair -> recover!
    await page1.close();
    await host.close();
    host = await startHost({ root: home1, port });
    const freshLink = await host.invoke('link', { review: opened.review });

    const page2 = await context.newPage();
    page2.on('pageerror', (e) => errors.push(e.message));
    await page2.goto(freshLink.url);
    await expect(page2.locator('#doc h1')).toHaveText('History policy');
    await ensureSheet(page2);
    const settledBtn2 = page2.locator('[data-g="settled"]');
    if ((await settledBtn2.isVisible()) && (await settledBtn2.getAttribute('aria-expanded')) === 'false')
      await settledBtn2.click();
    const row2 = page2.locator('[data-question="Q7"]');
    if (!(await row2.locator('textarea').isVisible())) await row2.locator('.q-h').click();
    await expect(row2.locator('textarea')).toHaveValue(draft);
    await page2.locator('#outboxBtn').click();
    await expect(page2.locator('#outbox')).toContainText(/Saved on host/i);

    // Replacement store at the EXACT same origin/port (new serviceId!).
    await host.close();
    host = await startHost({ root: home2, port });
    // Old tab must fail closed on refresh/check!
    await page2.reload();
    await expect(page2.locator('.gate')).toContainText(/Ask your agent for a fresh link/i, { timeout: 6000 });
    await expect(page2.locator('.gate')).toContainText(/proofsheet link --review/i);

    // Open a review in the replacement store at the same origin -> must NOT inherit store1's draft or receipt!
    const opened2 = await host.invoke('open', { workspace: work, path: file, watch: false });
    expect(opened2.review).toBe(opened.review);
    await page2.goto('about:blank');
    await page2.goto(opened2.url);
    await expect(page2.locator('#doc h1')).toHaveText('History policy');
    await ensureSheet(page2);
    const row3 = page2.locator('[data-question="Q7"]');
    if (!(await row3.locator('textarea').isVisible())) await row3.locator('.q-h').click();
    await expect(row3.locator('textarea')).toHaveValue('');
    await page2.locator('#outboxBtn').click();
    await expect(page2.locator('#outbox')).not.toContainText(/Saved on host/i);
    await page2.close();
    expect(errors).toEqual([]);
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('browser parking stops SSE and HTTP traffic when hidden and reconnects on return', async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), 'ps-park-'));
  const home = join(root, 'state');
  const work = join(root, 'work');
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(work, { mode: 0o700 });
  const file = join(work, 'review.json');
  writeFileSync(file, readFileSync('docs/tech/packet.example.json', 'utf8'));
  copyFileSync('tests/fixtures/modal.html', join(work, 'modal.html'));

  const host = await startHost({ root: home, port: 0 });
  try {
    const { review, url } = await host.invoke('open', { workspace: work, path: file, watch: true });
    await page.goto(url);
    await expect(page.locator('#doc h1')).toHaveText('History policy');
    await expect.poll(async () => (await host.invoke('status', { review })).browsers).toBe(1);

    // Park the tab by hiding visibility.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(async () => (await host.invoke('status', { review })).browsers).toBe(0);

    // Count any requests while parked over 1.5s -> must be zero!
    const parkedRequests: string[] = [];
    const listener = (req: { url: () => string }) => {
      if (req.url().includes('/v1/reviews/')) parkedRequests.push(req.url());
    };
    page.on('request', listener);
    await page.waitForTimeout(1500);
    page.off('request', listener);
    expect(parkedRequests).toEqual([]);

    // Resume on visibility return -> reconnects SSE and restores live presence!
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(async () => (await host.invoke('status', { review })).browsers).toBe(1);
  } finally {
    await page.close();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});
