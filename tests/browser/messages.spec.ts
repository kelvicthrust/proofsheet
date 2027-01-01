// The panel: replies are read in Messages, and everything is sent from the Outbox at the bottom of every tab.
import { expect, test, type Page } from '@playwright/test';
import { openOutbox, openTab } from './panel.ts';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startHost } from '../../packages/host/src/index.ts';

const shots = process.env.PROOFSHEET_SHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  const size = page.viewportSize()!.width < 761 ? 'phone' : 'desktop';
  await page.screenshot({ path: join(shots, `${name}-${size}.png`) });
};
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const long =
  'I tested the highlight at phone size and found two problems.\n\nThe first is fixed. A tall section now scrolls to its start.\n\nThe second is wide tables. They scroll sideways, so the highlighted cell can be out of sight.\n\nOn a phone, should the table scroll to the highlighted cell?';

async function setup(page: Page, notes = 0) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ps-msg-')));
  const [home, work] = [join(root, 'state'), join(root, 'work')];
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(work, { mode: 0o700 });
  const host = await startHost({ root: home, port: 0 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const packet = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
  copyFileSync('tests/fixtures/sample-wide.png', join(work, 'wide.png'));
  packet.assets = [{ id: 'wide', path: 'wide.png', mediaType: 'image/png' }];
  packet.changes = [];
  packet.documents = [packet.documents[0]];
  const paragraph = 'Keep every earlier version of a report so an audit can read what was approved. ';
  packet.documents[0].blocks = [
    { id: 'intro', kind: 'heading', level: 2, title: 'Change 3: Highlight the spot' },
    { id: 'text', kind: 'prose', markdown: paragraph.repeat(3) },
    ...Array.from({ length: 6 }, (_, i) => ({
      id: `filler-${i}`,
      kind: 'prose',
      markdown: `${paragraph.repeat(6)}`,
    })),
    {
      id: 'table',
      kind: 'table',
      caption: 'Sizes',
      columns: ['Screen', 'Rule'],
      rows: [
        { id: 'a', cells: ['Phone', 'One column'] },
        { id: 'b', cells: ['Desktop', 'Two columns'] },
      ],
    },
    { id: 'image', kind: 'media', asset: 'wide', alt: 'Wide map', caption: 'The route.' },
    { id: 'tall', kind: 'prose', markdown: `${paragraph.repeat(4)}\n\n`.repeat(24) },
  ];
  const [first] = packet.questions;
  packet.questions = [
    { ...first, context: 'text' },
    { ...first, id: 'Q8', context: 'table', required: false },
    { ...first, id: 'Q9', context: 'tall', required: false },
    { ...first, id: 'Q10', context: 'image', required: false },
  ];
  const file = join(work, 'test.json');
  writeFileSync(file, JSON.stringify(packet));
  const { url, review } = await host.invoke('open', { path: file, workspace: work, watch: false });
  await page.goto(url);
  await expect(page.locator('#doc h1')).toBeVisible();
  const phone = page.viewportSize()!.width < 761;
  let operation = 0;
  let lease = '';
  const agent = {
    items: async () => (await host.invoke('resume', { review })).items as any[],
    async pickUp() {
      lease ||= (await host.invoke('claim', { review, owner: 'agent' })).lease;
      const items = (await agent.items()).filter((i) => i.status === 'received');
      await host.invoke('ack', {
        review,
        lease,
        operationId: `ack-${++operation}`,
        items: items.map(({ id, version }) => ({ id, version })),
      });
    },
    async reply(text: string, reason?: string, outcome = 'answered') {
      lease ||= (await host.invoke('claim', { review, owner: 'agent' })).lease;
      const items = reason ? (await agent.items()).filter((i) => i.status === 'acknowledged') : [];
      await host.invoke('reply', {
        review,
        lease,
        operationId: `reply-${++operation}`,
        input: { text, items: items.map(({ id, version }) => ({ id, version, outcome, reason })) },
      });
    },
  };
  const ui = {
    tab: (name: 'questions' | 'notes' | 'messages') => openTab(page, name),
    outbox: () => openOutbox(page),
    async note(text: string, block = 'text') {
      if (phone && (await page.locator('#fold').isVisible())) await page.locator('#fold').click();
      const annotate = page.locator('#annotate');
      if ((await annotate.getAttribute('aria-pressed')) === 'false') await annotate.click();
      await page
        .locator(`#block-${block} p`)
        .first()
        .click({ position: { x: 5, y: 8 } });
      await page.locator('#composer textarea').fill(text);
      await page.locator('#composer [data-action=queue]').click();
      await expect(page.locator('#composer')).toBeHidden();
      await annotate.click();
    },
    async say(text: string) {
      await ui.outbox();
      await page.locator('#obMsg').fill(text);
      await page.locator('#obSend').click();
      await expect(page.locator('#tab-messages')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#outbox')).toHaveCount(0);
    },
  };
  for (let i = 0; i < notes; i++) await ui.note(`Note number ${i + 1}`);
  return {
    host,
    packet,
    async publish(base: number, change: (packet: any) => void) {
      change(packet);
      writeFileSync(file, JSON.stringify(packet));
      await host.invoke('open', { path: file, workspace: work, base, grant: false });
    },
    review,
    phone,
    agent,
    ui,
    errors,
    async close() {
      await host.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const onScreen = async (page: Page, selector: string) => {
  const box = (await page.locator(selector).boundingBox())!;
  const { width, height } = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
};

test('replies show in full in Messages and stay new until they are marked as read', async ({ page }) => {
  const s = await setup(page);
  try {
    await s.ui.say('First message');
    await expect(page.locator('.thread .turn').first()).toContainText('Waiting for the agent');
    await s.agent.pickUp();
    await expect(page.locator('.thread .turn').first()).toContainText('The agent is working on it');
    await expect(page.locator('.mine .when')).toContainText(/picked up \d/);
    await s.agent.reply('One short reply.', 'Noted.');
    const fresh = page.locator('.turn.unread');
    await expect(fresh).toHaveCount(1);
    await expect(page.locator('.newbar')).toContainText('1 new reply');
    await s.agent.reply(long);
    await expect(page.locator('.newbar button')).toHaveText('Mark both as read');
    await shot(page, 'messages');
    await s.agent.reply('A third.');
    await s.agent.reply(`${long}\n\n${long}`);
    await expect(fresh).toHaveCount(4);
    await expect(page.locator('#tab-messages .n')).toHaveText('4');
    // Nothing is cut short, and looking at replies or leaving the tab does not mark them.
    for (const turn of await fresh.all())
      expect(await turn.locator('.voice').evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThan(2);
    await fresh.last().scrollIntoViewIfNeeded();
    // The way to mark them stays in reach however long the replies are.
    await expect(page.locator('.newbar')).toBeInViewport();
    await s.ui.tab('questions');
    await page.reload();
    await s.ui.tab('messages');
    await expect(fresh).toHaveCount(4);
    await page.locator('.newbar button').click();
    await expect(fresh).toHaveCount(0);
    await expect(page.locator('#tab-messages .n')).toHaveText('');
    // Read replies stay in the conversation.
    await expect(page.locator('.theirs > .voice')).toHaveCount(4);
    expect(s.errors).toEqual([]);
  } finally {
    await s.close();
  }
});

test('the Outbox opens on the same tab with Send on screen, and a double press sends nothing', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const s = await setup(page);
  try {
    for (const count of [0, 3, 20]) {
      const have = await page.locator('#tab-notes .n').textContent();
      for (let i = Number(have); i < count; i++) await s.ui.note(`Note number ${i + 1}`);
      for (const tab of ['questions', 'notes', 'messages'] as const) {
        await s.ui.tab(tab);
        await expect(page.locator('#obSub')).toHaveText(count ? `${count} notes ready` : 'Message the agent');
        if (count === 3) await shot(page, `closed-${tab}`);
        const at = (await page.locator('#outboxBtn').boundingBox())!;
        // The second press lands where Send appears.
        const press = [at.x + at.width - 30, at.y + at.height / 2] as const;
        await page.mouse.click(...press);
        await page.mouse.click(...press);
        await expect(page.locator('#outbox')).toBeVisible();
        await expect(page.locator(`#tab-${tab}`)).toHaveAttribute('aria-selected', 'true');
        await onScreen(page, '#obSend');
        await onScreen(page, '#obMsg');
        // The Outbox opens part way, however much is waiting.
        expect((await page.locator('#pane').boundingBox())!.height).toBeGreaterThan(s.phone ? 100 : 240);
        if (count) await expect(page.locator('#obSend')).toBeEnabled();
        await expect(page.locator('#obSend')).toHaveText(count ? `Send ${count} items` : 'Send');
        if (tab !== 'notes') await shot(page, `open-${tab}-${count}`);
        await page.locator('#obClose').click();
        await expect(page.locator('#outboxBtn')).toBeFocused();
      }
      expect(await s.agent.items()).toHaveLength(0);
    }
    // End review and Send sit at opposite ends of one row.
    await s.ui.outbox();
    const [end, send] = await Promise.all(
      ['.endr', '#obSend'].map(async (x) => (await page.locator(x).boundingBox())!),
    );
    expect(send!.x - (end!.x + end!.width)).toBeGreaterThan(60);
    expect(Math.abs(send!.y + send!.height / 2 - end!.y - end!.height / 2)).toBeLessThan(3);
    await expect(page.locator('.endr')).toBeEnabled();
    await page.locator('.endr').click();
    await shot(page, 'end');
    await expect(page.locator('.endq')).toContainText('Your 20 unsent items stay on this device.');
    await page.keyboard.press('Escape');
    await expect(page.locator('#obSend')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#outbox')).toHaveCount(0);
    expect(s.errors).toEqual([]);
  } finally {
    await s.close();
  }
});

test('a message, an image and unsent notes survive tab switches and a reload', async ({ page }) => {
  const s = await setup(page, 2);
  try {
    await s.ui.outbox();
    await expect(page.locator('#obList .row')).toHaveCount(2);
    await page.locator('#obMsg').fill('Yes, scroll to the cell.');
    // The list folds so the reply stays in view, and opens again on request.
    await expect(page.locator('#obList')).toHaveCount(0);
    await page
      .locator('.ob input[type=file]')
      .setInputFiles({ name: 'spot.png', mimeType: 'image/png', buffer: png });
    await expect(page.getByRole('button', { name: 'Remove spot.png' })).toBeVisible();
    // An image still being added shows here too. Reload only once it is saved on this device.
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            new Promise<boolean>((resolve, reject) => {
              const open = indexedDB.open('proofsheet', 1);
              open.onerror = () => reject(open.error);
              open.onsuccess = () => {
                const all = open.result.transaction('kv').objectStore('kv').getAll();
                all.onerror = () => reject(all.error);
                all.onsuccess = () => {
                  open.result.close();
                  resolve(all.result.some((r) => r?.data?.files?.[0]?.name === 'spot.png'));
                };
              };
            }),
        ),
      )
      .toBe(true);
    await expect(page.locator('#obSend')).toHaveText('Send 2 items and message');
    if (!s.phone) {
      await page.locator('#tab-messages').click();
      await expect(page.locator('#obMsg')).toHaveValue('Yes, scroll to the cell.');
    }
    await page.reload();
    await s.ui.outbox();
    await expect(page.locator('#obMsg')).toHaveValue('Yes, scroll to the cell.');
    await expect(page.locator('.ob .files li')).toContainText('spot.png');
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    // Not now keeps the draft and leaves the rest ready.
    await page
      .locator('#obList .row')
      .first()
      .getByRole('button', { name: /^Not now/ })
      .click();
    await expect(page.locator('.left')).toContainText('1 unfinished note isn’t included.');
    await expect(page.locator('#obSend')).toHaveText('Send 1 item and message');
    await shot(page, 'unfinished');
    await page.locator('#obSend').click();
    await expect(page.locator('.turn h3')).toHaveText('You sent 1 item and a message');
    const items = await s.agent.items();
    expect(items.map((i) => i.body.kind)).toEqual(['annotation', 'message']);
    expect(items[1].body.files).toHaveLength(1);
    await expect(page.locator('.turn .thumb')).toHaveCount(1);
    await expect(page.locator('#tab-notes .n')).toHaveText('1');
    await shot(page, 'sent');
    expect(s.errors).toEqual([]);
  } finally {
    await s.close();
  }
});

test('the Outbox and Messages keep the reason for a clarification request', async ({ page }) => {
  const s = await setup(page);
  try {
    await s.ui.tab('questions');
    const question = page.locator('[data-question="Q7"]');
    await question.getByRole('button', { name: 'Ask to clarify' }).click();
    const reason = 'Which version should an audit use?';
    await question.getByLabel('Reason').fill(reason);
    await question.locator('[data-action=queue]').click();
    await s.ui.outbox();
    await expect(page.locator('#obList')).toContainText(reason);
    await page.locator('#obSend').click();
    await expect(page.locator('.thread .it')).toContainText(reason);
  } finally {
    await s.close();
  }
});

test('a sent answer keeps its wording in a newer revision only while the question is unchanged', async ({
  page,
}) => {
  const s = await setup(page);
  try {
    const [asked] = s.packet.questions;
    const [option] = asked.options;
    await s.ui.tab('questions');
    const question = page.locator(`[data-question="${asked.id}"]`);
    await question.locator('input[type=radio]').first().check();
    await question.locator('[data-action=queue]').click();
    await s.ui.outbox();
    await page.locator('#obSend').click();
    const line = page.locator('.thread .it').first();
    await expect(line).toContainText(option.label);

    await s.publish(1, (packet) => (packet.summary = 'Only the summary changed.'));
    await page.reload();
    await s.ui.tab('messages');
    await expect(line).toContainText(option.label);
    await expect(line).toContainText(asked.prompt);

    await s.publish(2, (packet) => {
      packet.questions[0].prompt = 'A different question?';
      packet.questions[0].options[0].label = 'A different choice';
    });
    await page.reload();
    await s.ui.tab('messages');
    await expect(line).toContainText(option.value);
    await expect(line).not.toContainText('A different');
  } finally {
    await s.close();
  }
});

test('the owner is on the right, the agent on the left, and each result sits with its reply', async ({
  page,
}) => {
  const s = await setup(page, 1);
  try {
    await s.ui.say('And keep it short.');
    await s.agent.pickUp();
    await s.agent.reply('Which one do you mean?', 'There are two sections.', 'clarify');
    const pane = (await page.locator('#pane').boundingBox())!;
    const mine = (await page.locator('.mine .bub').boundingBox())!;
    const theirs = (await page.locator('.theirs').boundingBox())!;
    expect(pane.x + pane.width - mine.x - mine.width).toBeLessThan(32);
    expect(mine.x - pane.x).toBeGreaterThan(50);
    expect(theirs.x - pane.x).toBeLessThan(20);
    expect(theirs.width).toBeGreaterThan(pane.width - 50);
    await expect(page.locator('.mine')).not.toContainText('Needs more from you');
    const needs = page.locator('.theirs .needs');
    await expect(needs).toHaveCount(2);
    await expect(needs.first()).toContainText('There are two sections.');
    await shot(page, 'chat');

    await page.locator('.newbar button').click();
    await needs.first().locator('.fu').click();
    await page.locator('.again textarea').fill('The first one.');
    await page.locator('.again').getByRole('button', { name: 'Add to Outbox' }).click();
    await expect(needs.first()).toContainText('Your follow-up goes with your next send.');
    await s.ui.outbox();
    await page.locator('#obSend').click();
    await expect(page.locator('.mine')).toHaveCount(2);
    await expect(page.locator('.mine').last()).toContainText('Follow-up to “Note number 1”');
    await expect(page.locator('.mine').last().locator('.pin')).toHaveCount(0);
    // It has been answered, so only the other one still asks.
    await expect(needs).toHaveCount(1);
    await expect(page.locator('.theirs')).toContainText('You followed up');
    await expect(page.getByText('Needs more from you:', { exact: true })).toHaveCount(1);
    await expect(page.locator('.mine').last()).toBeInViewport();
    expect(s.errors).toEqual([]);
  } finally {
    await s.close();
  }
});

test('Messages opens at the first new reply, follows from the end, and never moves a reader', async ({
  page,
}) => {
  const s = await setup(page);
  try {
    const gap = () =>
      page.evaluate(() => {
        const pane = document.getElementById('pane')!;
        const top = document.querySelector('.fresh')?.getBoundingClientRect().top;
        return {
          end: Math.round(pane.scrollHeight - pane.scrollTop - pane.clientHeight),
          fresh: top === undefined ? null : Math.round(top - pane.getBoundingClientRect().top),
          at: Math.round(pane.scrollTop),
        };
      });
    await s.ui.say('First message');
    await s.agent.pickUp();
    await s.agent.reply(`${long}\n\n${long}`, 'Noted.');
    await page.locator('.newbar button').click();
    await expect(page.locator('.fresh')).toHaveCount(0);
    await page.reload();
    await s.ui.tab('messages');
    await expect(page.locator('.theirs')).toHaveCount(1);
    await expect.poll(async () => (await gap()).end).toBeLessThan(2);

    // Long enough to fill the panel in any font, so its start can reach the top.
    await s.agent.reply(Array(6).fill(long).join('\n\n'));
    await expect(page.locator('.theirs')).toHaveCount(2);
    await expect.poll(async () => Math.abs((await gap()).fresh!)).toBeLessThan(2);
    await page.reload();
    await s.ui.tab('messages');
    await expect.poll(async () => Math.abs((await gap()).fresh ?? 99)).toBeLessThan(2);

    // A scroll right after the panel changes size belongs to the browser, not to a reader.
    await page.waitForTimeout(300);
    await page.locator('#pane').evaluate((e) => (e.scrollTop = 30));
    await page.waitForTimeout(200);
    await s.agent.reply('Another.');
    await expect(page.locator('.theirs')).toHaveCount(3);
    expect((await gap()).at).toBe(30);
    await page.locator('#pane').evaluate((e) => (e.scrollTop = e.scrollHeight));
    await expect.poll(async () => (await gap()).end).toBeLessThan(2);
    await s.agent.reply('One more update.');
    await expect(page.locator('.theirs')).toHaveCount(4);
    await expect.poll(async () => (await gap()).end).toBeLessThan(2);
    await page.locator('#pane').evaluate((e) => (e.scrollTop = 30));
    await s.ui.say('Thanks');
    await expect.poll(async () => (await gap()).end).toBeLessThan(2);
    await page.reload();
    await s.ui.tab('messages');
    await expect.poll(async () => Math.abs((await gap()).fresh ?? 99)).toBeLessThan(2);

    // Returning from another tab can show cached history before both new replies load.
    await page.locator('.newbar button').click();
    await expect(page.locator('.fresh')).toHaveCount(0);
    await s.ui.tab('questions');
    await s.agent.reply(Array(6).fill(long).join('\n\n'));
    await s.agent.reply('One last update.');
    await expect(page.locator('#tab-messages .n')).toHaveText('2');
    await s.ui.tab('messages');
    await expect(page.locator('.theirs.unread')).toHaveCount(2);
    await expect.poll(async () => Math.abs((await gap()).fresh ?? 99)).toBeLessThan(2);
    expect(s.errors).toEqual([]);
  } finally {
    await s.close();
  }
});

test('a phone panel reopens where it was, or at a reply that came while it was closed', async ({ page }) => {
  const s = await setup(page);
  try {
    test.skip(!s.phone, 'Phone only');
    const pane = page.locator('#pane');
    const at = () => pane.evaluate((e) => Math.round(e.scrollTop));
    await s.ui.say('First message');
    await s.agent.reply(Array(6).fill(long).join('\n\n'));
    await page.locator('.newbar button').click();
    await expect(page.locator('.fresh')).toHaveCount(0);
    // A scroll right after the panel changes size belongs to the browser, not to a reader.
    await page.waitForTimeout(300);
    await pane.evaluate((e) => (e.scrollTop = 120));
    await page.waitForTimeout(200);
    await page.locator('#fold').click();
    await expect(pane).toBeHidden();
    await page.locator('#phoneMessages').click();
    await expect.poll(at).toBe(120);

    await page.waitForTimeout(300);
    await page.locator('#fold').click();
    await expect(pane).toBeHidden();
    await s.agent.reply(Array(6).fill(long).join('\n\n'));
    await expect(page.locator('#phoneMessages .n')).toHaveText('1');
    await page.locator('#phoneMessages').click();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const top = (q: string) => document.querySelector(q)!.getBoundingClientRect().top;
          return Math.abs(top('.fresh') - top('#pane'));
        }),
      )
      .toBeLessThan(2);
    expect(s.errors).toEqual([]);
  } finally {
    await s.close();
  }
});

test('a long question ID stays on one line wherever it shows', async ({ page }) => {
  const s = await setup(page);
  try {
    const id = 'retention-policy-for-old-exports-and-archived-history';
    await s.publish(1, (packet) => {
      packet.questions[0].id = id;
      packet.questions[1].id = 's2-old';
      packet.questions.at(-1).requires &&= undefined;
    });
    await page.reload();
    const tidy = async (where: string) => {
      const tags = page.locator(`${where} .tag:visible`).filter({ hasText: /-/ });
      await expect(tags.first()).toBeVisible();
      for (const tag of await tags.all()) {
        const box = (await tag.boundingBox())!;
        expect(box.height).toBeLessThan(24);
        expect(await tag.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThan(2);
      }
      expect(await page.locator('#pane').evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
    };
    await s.ui.tab('questions');
    await shot(page, 'long-id-questions');
    await tidy('#pane');
    await tidy('#doc');
    // The question keeps most of the row.
    const [row, words] = await Promise.all(
      ['.q-h', '.q-h .t'].map(async (x) => (await page.locator(`.q.on ${x}`).boundingBox())!.width),
    );
    expect(words!).toBeGreaterThan(row! / 2);
    const question = page.locator(`[data-question="${id}"]`);
    await question.locator('input[type=radio]').first().check();
    await question.locator('[data-action=queue]').click();
    await s.ui.outbox();
    await shot(page, 'long-id-outbox');
    await tidy('#obList');
    await page.locator('#obSend').click();
    await expect(page.locator('.mine .it')).toContainText('Keep revision history?');
    await expect(page.locator('.mine')).not.toContainText(id);
    await s.publish(2, (packet) => (packet.questions[0].prompt = 'A different question?'));
    await s.agent.pickUp();
    await s.agent.reply('Recorded.', 'Thank you.');
    await page.reload();
    await s.ui.tab('messages');
    await expect(page.locator('.mine .q-l')).toHaveText(`Question ${id}`);
    for (const row of ['.mine', '.res']) {
      const label = page.locator(row).getByText(`Question ${id}`, { exact: true });
      await expect(label).toBeVisible();
      expect(
        await label.evaluate((e) => e.scrollHeight / parseFloat(getComputedStyle(e).lineHeight)),
      ).toBeLessThan(1.1);
    }
    expect(await page.locator('#pane').evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
    await shot(page, 'long-id-messages');
  } finally {
    await s.close();
  }
});

test('Reopen reaches the agent only when a send succeeds, and only once', async ({ page }) => {
  const s = await setup(page, 2);
  try {
    await s.ui.outbox();
    await expect(page.locator('#obSend')).toBeEnabled();
    await page.locator('#obSend').click();
    await expect(page.locator('.turn h3')).toHaveText('You sent 2 notes');
    await s.agent.pickUp();
    await s.agent.reply('Both are in.', 'The section is highlighted, then fades.', 'answered');
    await page.locator('.newbar button').click();
    await expect(page.locator('#tab-messages')).toBeFocused();
    const sent = page.locator('.all').first();
    await expect(sent).toContainText('Both done');
    await expect(sent).not.toHaveAttribute('open', '');
    await sent.locator('summary').click();
    const note = sent.locator('.res').nth(1);
    const reopen = async () => {
      await note.getByRole('button', { name: 'Follow up on “Note number 2”' }).click();
      await note.getByLabel('What still needs work? (optional)').fill('Too quick to notice.');
      await shot(page, 'again');
      await note.getByRole('button', { name: 'Add to Outbox' }).click();
      await expect(note).toContainText('Reopens when you send.');
      await expect(page.locator('#obSub')).toHaveText('1 reopened note ready');
    };
    // Escape closes the form, and the keyboard stays on the note.
    await note.getByRole('button', { name: 'Follow up on “Note number 2”' }).click();
    await page.keyboard.press('Escape');
    await expect(note.locator('.again')).toHaveCount(0);
    await expect(note).toBeFocused();
    await reopen();
    await shot(page, 'reopen');
    expect(await s.agent.items()).toHaveLength(0);
    await note.getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('#obSub')).toHaveText('Message the agent');
    await reopen();
    await page.reload();
    await s.ui.tab('messages');
    await sent.locator('summary').click();
    await expect(note).toContainText('Reopens when you send.');
    expect(await s.agent.items()).toHaveLength(0);

    // The host is unreachable, so nothing is delivered and everything is locked in place.
    let blocked = true;
    await page.route('**/batches', (route) => (blocked ? route.abort() : route.fallback()));
    await s.ui.outbox();
    await page.locator('#obMsg').fill('Please check this one again.');
    await page.locator('#obSend').click();
    await expect(page.locator('.fail')).toContainText('trying again won’t send anything twice.');
    await expect(page.locator('#obMsg')).toHaveCount(0);
    await expect(page.locator('.lockm')).toHaveText('Please check this one again.');
    await expect(note.getByRole('button', { name: 'Undo' })).toHaveCount(0);
    await shot(page, 'failed');
    expect(await s.agent.items()).toHaveLength(0);
    await page.locator('#obClose').click();
    await expect(page.locator('#outboxBtn')).toHaveAttribute('data-s', 'retry');
    await expect(page.locator('#obSub')).toHaveText('Not sent. Open to try again');

    // The next try is stored but its answer is lost. Trying again must not store it twice.
    blocked = false;
    let lost = 0;
    await page.route('**/batches', async (route) => {
      if (route.request().method() !== 'POST' || lost++) return route.fallback();
      await route.fetch();
      await route.abort();
    });
    await page.locator('#outboxBtn').click();
    await page.locator('[data-action=retry]').click();
    await expect(page.locator('[data-pending]')).toHaveCount(0, { timeout: 15_000 });
    const items = await s.agent.items();
    expect(items.map((i) => i.body.kind)).toEqual(['reopen', 'message']);
    expect(items[0].body.note).toBe('Too quick to notice.');
    expect(items[0].original.note).toBe('Note number 2');
    if (await page.locator('#obClose').isVisible()) await page.locator('#obClose').click();
    await s.ui.tab('messages');
    await expect(page.locator('.mine h3').last()).toHaveText('You sent 1 item and a message');
    await expect(page.locator('.mine').last().locator('.it').first()).toContainText(
      'Reopened: Note number 2',
    );
    if (!(await note.isVisible())) await sent.locator('summary').click();
    await expect(note).toContainText('You reopened this.');
    expect(s.errors).toEqual([]);
  } finally {
    await s.close();
  }
});

for (const motion of ['reduce', 'no-preference'] as const)
  test(`Show in the review highlights the section once and clears (${motion})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion });
    const s = await setup(page);
    try {
      const lit = page.locator('[data-flash]');
      for (const [id, block] of [
        ['Q7', 'text'],
        ['Q8', 'table'],
        ['Q10', 'image'],
        ['Q9', 'tall'],
      ] as const) {
        await s.ui.tab('questions');
        const question = page.locator(`[data-question="${id}"]`);
        if (!(await question.isVisible())) await page.locator('[data-g=later]').click();
        const head = question.locator('.q-h');
        if ((await head.getAttribute('aria-expanded')) === 'false') await head.click();
        await question.locator('[data-action=show-context]').click();
        await expect(lit).toHaveCount(1);
        await expect(lit).toHaveAttribute('id', `block-${block}`);
        const drawn = await lit.evaluate((e) => getComputedStyle(e, '::after').animationName);
        expect(drawn).toBe(motion === 'reduce' ? 'none' : 'ps-flash');
        if (motion === 'reduce') await shot(page, `highlight-${block}`);
        const [top, view] = await lit.evaluate((e) => [
          e.getBoundingClientRect().top,
          document.getElementById('view-document')!.getBoundingClientRect().top,
        ]);
        if (block === 'tall') {
          expect(top! - view!).toBeGreaterThanOrEqual(0);
          expect(top! - view!).toBeLessThan(40);
        } else await expect(lit).toBeInViewport();
        if (id === 'Q7' && !s.phone) {
          // A second click starts over instead of stacking.
          await page.waitForTimeout(1200);
          await question.locator('[data-action=show-context]').click();
          await page.waitForTimeout(1600);
          await expect(lit).toHaveCount(1);
        }
        await expect(lit).toHaveCount(0, { timeout: 4000 });
      }
      expect(s.errors).toEqual([]);
    } finally {
      await s.close();
    }
  });

test('with a phone keyboard open, the reply and Send both stay in view', async ({ page }) => {
  const s = await setup(page, 3);
  try {
    test.skip(!s.phone, 'Phone only');
    await expect(page.locator('#phoneOutbox')).toHaveText('Outbox 3');
    await shot(page, 'reading');
    for (const id of ['#phoneQuestions', '#phoneMessages', '#phoneOutbox']) {
      await onScreen(page, id);
      expect((await page.locator(id).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await s.agent.reply(long);
    await expect(page.locator('#phoneMessages .n')).toHaveText('1');
    await page.locator('#phoneMessages').click();
    await expect(page.locator('.turn.unread')).toHaveCount(1);
    await s.ui.outbox();
    await page.locator('#obMsg').click();
    await page.setViewportSize({ width: 390, height: 430 });
    await page
      .locator('#obMsg')
      .fill('Yes, scroll to the cell, but keep the first column in view so I know the row.');
    await expect(page.locator('body')).toHaveClass(/tight/);
    await expect(page.locator('#tab-messages')).toBeHidden();
    await onScreen(page, '#obSend');
    await onScreen(page, '#obMsg');
    await expect
      .poll(() =>
        page.evaluate(() => {
          const pane = document.getElementById('pane')!.getBoundingClientRect();
          const last = document.querySelector('.turn.unread .voice > :last-child')!.getBoundingClientRect();
          return last.bottom <= pane.bottom + 1 && last.bottom > pane.top + 20;
        }),
      )
      .toBe(true);
    await shot(page, 'keyboard');
    const small = await page
      .locator('.ob button:visible, .ob textarea:visible')
      .evaluateAll((all) =>
        all.filter((e) => e.getBoundingClientRect().height < 44).map((e) => e.textContent),
      );
    expect(small).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(s.errors).toEqual([]);
  } finally {
    await s.close();
  }
});
