// M3 browser parity tests: D7 Contents label, wide diagrams/figures, safe Markdown replies,
// rail collapse, overflow DOM outline, preview pixel region fallback, and approval flow.
import { test, expect } from '@playwright/test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startHost } from '../../packages/host/src/index.ts';

test('D7 Contents label, wide figure breakout, change summary, safe Markdown reply, rail collapse and approval', async ({
  page,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'ps-m3-'));
  const home = join(root, 'state');
  const work = join(root, 'work');
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(work, { mode: 0o700 });

  copyFileSync('tests/fixtures/sample-wide.png', join(work, 'wide.png'));
  copyFileSync('tests/fixtures/modal.html', join(work, 'modal.html'));

  const packet = {
    schemaVersion: 1,
    key: 'm3-parity',
    project: 'Proofsheet',
    title: 'M3 Parity Review',
    summary: 'Verify D7 layout, safe Markdown replies, pixel regions and approval.',
    outcome: 'Confirm all reading and decision controls work cleanly.',
    changes: [{ block: 'sec2', summary: 'Updated wide topology diagram and approval criteria.' }],
    sources: [],
    assets: [
      { id: 'wide', path: 'wide.png', mediaType: 'image/png' },
      { id: 'modal', path: 'modal.html', mediaType: 'text/html' },
    ],
    documents: [
      {
        id: 'doc1',
        title: 'Architecture',
        sources: [],
        blocks: [
          { id: 'h1', kind: 'heading', level: 2, title: 'Overview' },
          { id: 'p1', kind: 'prose', markdown: 'Standard **reading** measure with `code`.' },
          { id: 'sec2', kind: 'heading', level: 2, title: 'System topology' },
          {
            id: 'fig1',
            kind: 'media',
            asset: 'wide',
            alt: 'Wide topology',
            caption: 'Topology diagram wider than 46rem.',
          },
          {
            id: 'diag1',
            kind: 'diagram',
            source: 'flowchart LR\n  A[Browser] --> B[Host]',
            alt: 'Flowchart',
          },
          { id: 'prev1', kind: 'preview', asset: 'modal', title: 'Modal demo', resources: [] },
        ],
      },
    ],
    questions: [
      {
        id: 'Q1',
        kind: 'single',
        prompt: 'Keep wide diagrams?',
        why: 'Readability on wide screens.',
        context: 'fig1',
        required: true,
        custom: false,
        recommend: 'yes',
        options: [
          { value: 'yes', label: 'Yes, break out', consequence: 'Wider diagrams on desktop.' },
          { value: 'no', label: 'No, stay narrow', consequence: 'Constrained to 46rem.' },
        ],
      },
      {
        id: 'AP1',
        kind: 'approval',
        scope: 'm3-scope',
        covers: ['doc1'],
        requires: ['Q1'],
        prompt: 'Approve M3 scope?',
        why: 'Explicit revision acceptance.',
        context: 'p1',
        required: false,
      },
      {
        id: 'Q2',
        kind: 'text',
        prompt: 'Which caption should we use?',
        why: 'Optional detail for the wide figure.',
        context: 'fig1',
        required: false,
      },
    ],
  };

  const file = join(work, 'packet.json');
  writeFileSync(file, JSON.stringify(packet));

  const host = await startHost({ root: home, port: 0 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  try {
    const { review, url } = await host.invoke('open', { workspace: work, path: file, watch: false });
    await page.goto(url);
    await expect(page.locator('#doc h1')).toHaveText('M3 Parity Review');
    expect(await page.title()).toBe('M3 Parity Review · Proofsheet');

    const viewportWidth = page.viewportSize()!.width;
    const phone = viewportWidth < 761;

    // 1. Desktop Contents label visible at top of page (data-top set) at >=1280px!
    await expect(page.locator('#nav')).toHaveAttribute('data-top', '');
    if (viewportWidth >= 1280) {
      const labelWidth = await page
        .locator('#tocBtn span')
        .evaluate((el) => el.getBoundingClientRect().width);
      expect(labelWidth).toBeGreaterThan(30);
    }

    // 2. Wide figure & wide diagram break out wider than .doc text column on wide screens!
    const wideFig = page.locator('#block-fig1 figure.fig');
    await expect(wideFig).toHaveClass(/wide/, { timeout: 5000 });
    await expect(page.locator('#block-diag1 figure.fig')).toHaveClass(/wide/);
    if (viewportWidth >= 1280) {
      const widths = await page.evaluate(() => ({
        doc: document.querySelector('#doc p')!.getBoundingClientRect().width,
        fig: document.querySelector('#block-fig1 figure.fig')!.getBoundingClientRect().width,
      }));
      expect(widths.fig).toBeGreaterThan(widths.doc + 20);
    }

    // 3. Change summary .points renders with jump button.
    await expect(page.locator('.points li')).toContainText('Updated wide topology diagram');

    // 4. Desktop rail collapse & restore (F2.05).
    if (!phone) {
      await page.locator('#collapseRail').click();
      await expect(page.locator('#railRestore')).toBeVisible();
      await expect(page.locator('#side')).toBeHidden();
      await page.setViewportSize({ width: 390, height: 800 });
      await expect(page.locator('#sheetBar')).toBeVisible();
      await page.locator('#sheetBar').click();
      await page.locator('#fold').click();
      await expect(page.locator('#sheetBar')).toBeFocused();
      await page.locator('#moreBtn').click();
      await expect(page.locator('#moreMenu')).toBeInViewport();
      await page.keyboard.press('Escape');
      await page.setViewportSize({ width: viewportWidth, height: 800 });
      await page.locator('#railRestore').click();
      await expect(page.locator('#side')).toBeVisible();
    }

    // 5. Preview pixel region fallback (F3.06).
    await page.getByRole('button', { name: 'Prototype', exact: true }).click();
    await page.locator('#annotate').click();
    await page.getByRole('button', { name: 'Mark pixel region' }).click();
    const overlay = page.locator('.region-overlay');
    await expect(overlay).toBeVisible();
    const box = (await overlay.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.up();
    await expect(page.locator('#composer')).toBeVisible();
    await page.locator('#composer textarea').fill('Pixel area note');
    await page.locator('#composer [data-action=queue]').click();
    await page.locator('#annotate').click(); // turn off Annotate
    await page.getByRole('button', { name: 'Document', exact: true }).click();

    // 6. Answer Q1, send, reply with safe Markdown + unsafe HTML/link (F2.04), and approve AP1!
    if (phone) await page.locator('#sheetBar').click();
    const q1 = page.locator('[data-question="Q1"]');
    if (!(await q1.locator('textarea').isVisible())) await q1.locator('.q-h').click();
    // An approval stays out of the list and the counts until its answers are on the host.
    const ap1 = page.locator('[data-question="AP1"]');
    const q2 = page.locator('[data-question="Q2"]');
    const count = page.locator('#tab-questions .n');
    const next = page.locator('.approval-next');
    await expect(count).toHaveText('2');
    await expect(ap1).toHaveCount(0);
    await expect(next).toHaveText('Approval opens after you answer and send Q1.');
    await q1.locator('input[type=radio]').first().check();
    await q1.locator('[data-action=queue]').click();
    await expect(q1.locator('.q-h')).toHaveAttribute('aria-expanded', 'false');
    await expect(q2.locator('.q-h')).toHaveAttribute('aria-expanded', 'true');
    await expect(count).toHaveText('1');
    await expect(ap1).toHaveCount(0);
    await expect(next).toHaveText('Approval opens after you send Q1.');
    await page.locator('#outboxBtn').click();
    await page.locator('#obSend').click();
    await expect(page.locator('#outbox')).toContainText(/Saved on host/i, { timeout: 6000 });
    await expect(next).toHaveText('Approval opens once the agent has worked through what you sent.');
    await expect(count).toHaveText('1');
    await expect(ap1).toHaveCount(0);

    const { lease } = await host.invoke('claim', { review, owner: 'm3-agent' });
    const items = (await host.invoke('resume', { review })).items;
    const ans = items.find((i: any) => i.body.kind === 'answer');
    await host.invoke('ack', { review, lease, operationId: 'm3-ack', items: [{ id: ans.id, version: 1 }] });
    await host.invoke('reply', {
      review,
      lease,
      operationId: 'm3-reply',
      input: {
        text: 'Applied **wide** layout with `fig.wide`.\n\n- Check [docs](https://example.com)\n- Literal <script>alert(1)</script> and [bad](javascript:alert(1))\n\nA | B | C | D\n--- | --- | --- | ---\n1 | 2 | 3 | 4',
        items: [{ id: ans.id, version: 2, outcome: 'answered' }],
      },
    });
    // The pixel note went out in the same batch, so the agent still has work.
    await expect(ap1).toHaveCount(0);
    const rest = items.filter((i: any) => i.id !== ans.id);
    await host.invoke('ack', {
      review,
      lease,
      operationId: 'm3-ack-rest',
      items: rest.map((i: any) => ({ id: i.id, version: 1 })),
    });
    await host.invoke('reply', {
      review,
      lease,
      operationId: 'm3-reply-rest',
      input: {
        text: 'Noted.',
        items: rest.map((i: any) => ({ id: i.id, version: 2, outcome: 'answered' })),
      },
    });
    await expect(count).toHaveText('2');
    await expect(ap1).toHaveCount(1);

    // Inspect agent reply Markdown rendering (F2.04).
    const convBtn = page.locator('#outbox').getByRole('button', { name: /Conversation/ });
    await expect(convBtn).toContainText('2 unread', { timeout: 6000 });
    await convBtn.click();
    const replyBox = page.locator('#outbox .batch[data-unread] .said').first();
    await expect(replyBox.locator('b')).toHaveText('wide');
    await expect(replyBox.locator('code')).toHaveText('fig.wide');
    await expect(replyBox.locator('a[href="https://example.com"]')).toHaveText('docs');
    await expect(replyBox.locator('script')).toHaveCount(0);
    await expect(replyBox).toContainText('<script>alert(1)</script>');
    await expect(replyBox.locator('a[href^="javascript:"]')).toHaveCount(0);
    const table = replyBox.locator('.md-table-wrap');
    await expect(table).toBeVisible();
    expect(await table.evaluate((el) => el.clientWidth <= el.parentElement!.clientWidth)).toBe(true);
    await page.locator('#obClose').click();

    // Approve AP1 explicitly!
    if (phone && (await page.locator('#sheetBar').isVisible())) await page.locator('#sheetBar').click();
    const laterBtn = page.locator('[data-g="later"]');
    if ((await laterBtn.isVisible()) && (await laterBtn.getAttribute('aria-expanded')) === 'false')
      await laterBtn.click();
    await expect(next).toHaveCount(0);
    // The host freezes optional covered answers, so don't strand an unsent edit.
    await q2.getByLabel('Your answer').fill('Wide view');
    await ap1.locator('.q-h').click();
    await expect(ap1.getByRole('button', { name: 'Approve…' })).toBeDisabled();
    await q2.locator('.q-h').click();
    await q2.getByLabel('Your answer').fill('');
    await ap1.locator('.q-h').click();
    await ap1.getByRole('button', { name: 'Approve…' }).click();
    await ap1.getByRole('button', { name: 'Confirm approval' }).click();
    await expect(ap1).toContainText('Approved for revision 1', { timeout: 5000 });

    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the reading column follows the space beside the rail and a long prototype title wraps', async ({
  page,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'ps-width-'));
  const home = join(root, 'state');
  const work = join(root, 'work');
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(work, { mode: 0o700 });
  copyFileSync('tests/fixtures/modal.html', join(work, 'modal.html'));
  const file = join(work, 'packet.json');
  writeFileSync(
    file,
    JSON.stringify({
      schemaVersion: 1,
      key: 'reading-width',
      project: 'Proofsheet',
      title: 'Reading width',
      summary: 'Check the reading column.',
      outcome: 'The column uses the space it has.',
      changes: [],
      sources: [],
      assets: [{ id: 'modal', path: 'modal.html', mediaType: 'text/html' }],
      documents: [
        {
          id: 'doc1',
          title: 'Plan',
          sources: [],
          blocks: [
            { id: 'p1', kind: 'prose', markdown: 'A paragraph that fills the column. '.repeat(20) },
            {
              id: 'prev1',
              kind: 'preview',
              asset: 'modal',
              title: 'Interactive mockup with a status bar, inline review and home options. '
                .repeat(3)
                .trim(),
              resources: [],
            },
          ],
        },
      ],
      questions: [],
    }),
  );
  const host = await startHost({ root: home, port: 0 });
  try {
    const { url } = await host.invoke('open', { workspace: work, path: file, watch: false });
    await page.goto(url);
    await expect(page.locator('#block-p1')).toBeVisible();
    const measure = () =>
      page.evaluate(() => {
        const surface = document.querySelector('#view-document')!;
        const text = document.querySelector('#block-p1 p')!.getBoundingClientRect();
        const button = document.querySelector('#block-prev1 .btn')!.getBoundingClientRect();
        return {
          text: text.width,
          overhang: button.right - text.right,
          buttonHeight: button.height,
          sideways: surface.scrollWidth - surface.clientWidth,
        };
      });
    const fits = (at: Awaited<ReturnType<typeof measure>>) => {
      expect(at.overhang).toBeLessThanOrEqual(1);
      expect(at.sideways).toBe(0);
      expect(at.buttonHeight).toBeGreaterThan(45);
    };
    fits(await measure());

    if (page.viewportSize()!.width > 760) {
      await page.setViewportSize({ width: 1720, height: 900 });
      const rail = (px: number) =>
        page.evaluate((width) => document.body.style.setProperty('--rail', `${width}px`), px);
      await rail(560);
      const wideRail = await measure();
      fits(wideRail);
      expect(wideRail.text).toBeGreaterThan(780);
      await rail(300);
      const narrowRail = await measure();
      fits(narrowRail);
      expect(narrowRail.text).toBeGreaterThan(wideRail.text);
      await page.locator('#collapseRail').click();
      await expect(page.locator('#side')).toBeHidden();
      const noRail = await measure();
      fits(noRail);
      expect(noRail.text).toBeGreaterThan(narrowRail.text);
      // Wider, but never so wide that lines become hard to follow.
      expect(noRail.text).toBeLessThan(960);
    }
  } finally {
    await page.close();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});
