import { expect, test, type Locator } from '@playwright/test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Annotate lights up, marks and anchors exactly the element under the pointer', async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), 'ps-aim-'));
  const home = join(root, 'state');
  mkdirSync(home, { mode: 0o700 });
  const { startHost } = await import('../../packages/host/src/index.ts');
  const host = await startHost({ root: home, port: 0 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const packet = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
    packet.assets = [];
    packet.questions = [];
    packet.documents = [
      {
        id: 'doc',
        title: 'Targets',
        sources: [],
        blocks: [
          {
            id: 'plan',
            kind: 'table',
            caption: 'Plan',
            columns: ['Phase', 'Check', 'Status'],
            rows: ['one', 'two', 'three', 'four'].map((id) => ({
              id,
              cells: [`Phase ${id}`, `Round trips for ${id} succeed with zero duplicate writers.`, 'Pending'],
            })),
          },
          {
            id: 'prose',
            kind: 'prose',
            markdown: [
              'First 🧭 paragraph.',
              '',
              'Second paragraph with `code`.',
              '',
              '- Alpha',
              '- Beta item',
              '',
              '| Key | Value |',
              '| --- | --- |',
              '| k1 | v1 |',
              '| k2 | v2 |',
            ].join('\n'),
          },
          { id: 'single', kind: 'prose', markdown: 'Only one paragraph here.' },
          { id: 'steps', kind: 'steps', items: ['Verify the receipt.'] },
        ],
      },
    ];
    const path = join(root, 'test.json');
    writeFileSync(path, JSON.stringify(packet));
    const { url, review } = await host.invoke('open', { path, workspace: root, watch: false });
    await page.goto(url);
    await page.locator('#annotate').click();

    const phone = page.viewportSize()!.width <= 760;
    const composer = page.locator('#composer');
    const only = async (attribute: string, element: Locator) => {
      await expect(page.locator(`[${attribute}]`)).toHaveCount(1);
      await expect(element).toHaveAttribute(attribute, '');
    };
    const note = async (element: Locator, label: string) => {
      await element.scrollIntoViewIfNeeded();
      await element.hover();
      await only('data-aim', element);
      await element.click();
      await expect(composer).toBeVisible();
      await expect(composer).toContainText(label);
      await only('data-picked', element);
      await composer.locator('textarea').fill(`Note on ${label}`);
      await composer.locator('[data-action=queue]').click();
      await expect(page.locator('[data-picked]')).toHaveCount(0);
    };

    const plan = page.locator('#block-plan');
    const prose = page.locator('#block-prose');
    const cell = plan.locator('td[data-row="two"][data-column="2"]');

    // The note opens beside its cell, not beside the table.
    await cell.scrollIntoViewIfNeeded();
    await cell.click();
    if (!phone) {
      const at = (await cell.boundingBox())!;
      const box = (await composer.boundingBox())!;
      const gap = Math.max(box.y - (at.y + at.height), at.y - (box.y + box.height));
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThan(20);
      expect(Math.abs(box.x - at.x)).toBeLessThan(2);
    }
    await page.keyboard.press('Escape');

    await note(cell, 'Table cell');
    // Phones stack rows and hide the header.
    if (!phone) await note(plan.locator('th').nth(1), 'Table header');
    await note(prose.locator('p').nth(1), 'Passage');
    await note(prose.locator('li').nth(1), 'List item');
    await note(prose.locator('td').nth(3), 'Table cell');
    await note(page.locator('#block-single'), 'Passage');
    await note(page.locator('#block-steps li'), 'List item');

    // Selecting part of a paragraph marks only those words.
    await prose
      .locator('p')
      .nth(1)
      .evaluate((p) => getSelection()!.setBaseAndExtent(p.firstChild!, 7, p.firstChild!, 16));
    await page.locator('#pick').click();
    await expect(composer).toContainText('Selected text');
    await expect(page.locator('[data-picked]')).toHaveCount(0);
    expect(
      await page.evaluate(() => [...(CSS.highlights.get('picked') ?? [])].map((range) => String(range))),
    ).toEqual(['paragraph']);
    await composer.locator('textarea').press('Escape');
    expect(await page.evaluate(() => CSS.highlights.has('picked'))).toBe(false);

    if (phone) await page.locator('#sheetBar').click();
    await page.locator('#outboxBtn').click();
    await page.locator('#obSend').click();
    await expect(page.locator('[data-receipt="host"]')).toBeVisible();
    const items = (await host.invoke('resume', { review })).items;
    const anchors = items.map((i: any) => i.body.anchor);
    expect(anchors.map((a: any) => [a.block, a.kind, a.quote])).toEqual([
      ['plan', 'cell', 'Round trips for two succeed with zero duplicate writers.'],
      ...(phone ? [] : [['plan', 'range', 'Check']]),
      ['prose', 'range', 'Second paragraph with code.'],
      ['prose', 'range', 'Beta item'],
      ['prose', 'range', 'v2'],
      ['single', 'block', undefined],
      ['steps', 'range', 'Verify the receipt.'],
    ]);
    expect(anchors[0]).toMatchObject({ row: 'two', column: 2 });
    // Offsets count Unicode scalars, so the emoji is one.
    expect(anchors.find((a: any) => a.block === 'prose').start).toBe([...'First 🧭 paragraph.'].length + 1);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a note keeps its buttons on screen as the text grows', async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), 'ps-grow-'));
  const home = join(root, 'state');
  mkdirSync(home, { mode: 0o700 });
  copyFileSync('tests/fixtures/modal.html', join(root, 'modal.html'));
  const { startHost } = await import('../../packages/host/src/index.ts');
  const host = await startHost({ root: home, port: 0 });
  try {
    const packet = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
    packet.assets = [{ id: 'modal', path: 'modal.html', mediaType: 'text/html' }];
    packet.questions = [];
    packet.documents = [
      {
        id: 'doc',
        title: 'Notes',
        sources: [],
        blocks: [
          ...Array.from({ length: 30 }, (_, i) => ({
            id: `p${i}`,
            kind: 'prose',
            markdown: `Paragraph number ${i}.`,
          })),
          { id: 'demo', kind: 'preview', asset: 'modal', title: 'Demo', resources: [] },
        ],
      },
    ];
    const path = join(root, 'test.json');
    writeFileSync(path, JSON.stringify(packet));
    const { url } = await host.invoke('open', { path, workspace: root, watch: false });
    await page.goto(url);
    await page.locator('#annotate').click();

    const phone = page.viewportSize()!.width <= 760;
    const composer = page.locator('#composer');
    const text = composer.locator('textarea');
    const queue = composer.locator('[data-action=queue]');
    const long = 'A long note that wraps over many lines. '.repeat(20);
    const bottom = async (element: Locator) => {
      const box = (await element.boundingBox())!;
      return box.y + box.height;
    };
    const height = async () => (await composer.boundingBox())!.height;
    const growsOnScreen = async () => {
      const before = await height();
      await text.fill(long);
      await expect.poll(height).toBeGreaterThan(before + 60);
      await expect(queue).toBeInViewport({ ratio: 1 });
      expect(await bottom(composer)).toBeLessThanOrEqual(page.viewportSize()!.height);
    };

    // A note under a passage low on the page.
    const low = page.locator('#block-p20 p');
    await low.evaluate((p) => {
      const surface = document.querySelector('#view-document')!;
      surface.scrollTop += p.getBoundingClientRect().bottom - surface.getBoundingClientRect().bottom + 260;
    });
    await low.click();
    await growsOnScreen();
    await queue.click();
    await expect(composer).toBeHidden();

    // A note above a passage at the very bottom never grows over the passage.
    if (!phone) {
      const last = page.locator('#block-p21 p');
      await last.evaluate((p) => {
        const surface = document.querySelector('#view-document')!;
        surface.scrollTop += p.getBoundingClientRect().bottom - surface.getBoundingClientRect().bottom + 20;
      });
      await last.click();
      await growsOnScreen();
      expect(await bottom(composer)).toBeLessThanOrEqual((await last.boundingBox())!.y);
      await queue.click();
    }

    // A note in the corner, over a prototype.
    await page.getByRole('button', { name: 'Prototype', exact: true }).click();
    await page.getByRole('button', { name: 'Note on whole preview' }).click();
    await growsOnScreen();

    if (!phone) {
      // A persisted wide rail can leave less than the usual composer width after resizing.
      const original = page.viewportSize()!;
      await page.evaluate(() => document.body.style.setProperty('--rail', '560px'));
      await page.setViewportSize({ width: 800, height: 860 });
      const stage = (await page.locator('#stage').boundingBox())!;
      await expect
        .poll(() => composer.evaluate((el) => el.getBoundingClientRect().right))
        .toBeLessThanOrEqual(stage.x + stage.width);
      await expect(queue).toBeInViewport({ ratio: 1 });
      await page.evaluate(() => document.body.style.removeProperty('--rail'));
      await page.setViewportSize(original);
    }

    // Too short for the whole note: it stays inside the window and scrolls to its buttons.
    await page.setViewportSize({ width: page.viewportSize()!.width, height: 300 });
    await expect.poll(() => bottom(composer)).toBeLessThanOrEqual(300);
    await queue.scrollIntoViewIfNeeded();
    await expect(queue).toBeInViewport({ ratio: 1 });
    await queue.click();
    await expect(composer).toBeHidden();
  } finally {
    await page.close();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});
