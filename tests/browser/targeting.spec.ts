import { expect, test, type Locator } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
