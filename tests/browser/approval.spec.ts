// An approval must reach the agent: as an item it can pick up, and as one message to the original chat.
import { expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startHost } from '../../packages/host/src/index.ts';

test('an approval waits for the agent, sits beside Queue comment and is delivered once', async ({ page }) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ps-approve-')));
  const home = join(root, 'state');
  const work = join(root, 'work');
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(work, { mode: 0o700 });
  const log = join(root, 'sent.log');
  const orca = join(root, 'fake-orca');
  const place = {
    orcaSessionId: 'sess-demo',
    kind: 'chat',
    hostId: 'local',
    worktreeId: `wt-1::${work}`,
    paneKey: 'pane-1',
    title: 'Harbor review thread',
  };
  const shown = {
    ok: true,
    result: { orcaSessionId: 'sess-demo', kind: 'chat', places: [place] },
    _meta: { runtimeId: 'rt-1' },
  };
  writeFileSync(
    orca,
    `#!${process.execPath}
const args = process.argv.slice(2);
if (args[1] === 'show') console.log(${JSON.stringify(JSON.stringify(shown))});
else if (args[1] === 'send') {
  require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
  console.log(JSON.stringify({ ok: true, result: { requestId: 'req-1' } }));
} else process.exit(1);
`,
    { mode: 0o700 },
  );
  const messages = () => {
    try {
      return readFileSync(log, 'utf8').trim().split('\n');
    } catch {
      return [];
    }
  };
  const host = await startHost({
    root: home,
    port: 0,
    pickup: { hostId: 'mini', orca: { bin: orca } },
  });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const packet = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
    packet.documents[0].blocks = [packet.documents[0].blocks[0]];
    packet.assets = [];
    packet.questions.push({ ...packet.questions[1], id: 'second', scope: 'second' });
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
    await expect(page.locator('#doc h1')).toBeVisible();
    const phone = page.viewportSize()!.width < 761;
    if (phone) await page.locator('#sheetBar').click();
    const question = page.locator('[data-question="Q7"]');
    const approval = page.locator('[data-question="approve"]');
    if (!(await question.locator('textarea').isVisible())) await question.locator('.q-h').click();
    await question.locator('input[type=radio]').first().check();
    await question.locator('[data-action=queue]').click();
    await page.locator('#outboxBtn').click();
    await page.locator('.ob-notify input').uncheck();
    await page.locator('#obSend').click();
    await expect(page.locator('#outbox [data-batch]')).toHaveCount(1);
    await page.locator('#obClose').click();

    // Stored answers are not enough. The agent has to finish first.
    await expect(page.locator('.approval-next')).toHaveText(
      'Approvals open once the agent has worked through what you sent.',
    );
    await expect(approval).toHaveCount(0);
    const { lease } = await host.invoke('claim', { review, owner: 'agent' });
    const items = (await host.invoke('resume', { review })).items;
    const at = (version: number) => items.map((i: any) => ({ id: i.id, version }));
    await host.invoke('ack', { review, lease, operationId: 'ack', items: at(1) });
    await expect(page.locator('#activityPill')).toContainText(/Agent working/i);
    await expect(approval).toHaveCount(0);
    await host.invoke('reply', {
      review,
      lease,
      operationId: 'reply',
      input: { text: 'Done.', items: at(2).map((i: object) => ({ ...i, outcome: 'answered' })) },
    });
    await expect(page.locator('.approval-next')).toHaveCount(0);
    const later = page.locator('[data-g="later"]');
    if ((await later.getAttribute('aria-expanded')) === 'false') await later.click();
    if ((await approval.locator('.q-h').getAttribute('aria-expanded')) === 'false')
      await approval.locator('.q-h').click();

    // Approve shares a row with Queue comment.
    const approve = approval.getByRole('button', { name: 'Approve…' });
    await approval.locator('textarea').fill('Hold off');
    await expect(approve).toBeDisabled();
    await approval.locator('textarea').clear();
    await expect(approve).toBeEnabled();
    const beside = (await approval.locator('[data-action=queue]').boundingBox())!;
    const box = (await approve.boundingBox())!;
    expect(Math.abs(box.y - beside.y)).toBeLessThan(2);
    expect(box.x - (beside.x + beside.width)).toBeLessThan(12);
    expect(box.x).toBeGreaterThan(beside.x);

    // The agent's listener is still live, so the chat is told only once it lets go.
    let requests = 0;
    page.on('request', (request) => {
      if (request.url().endsWith('/reconnect')) requests++;
    });
    await approve.click();
    await expect(approval).toContainText('Harbor review thread');
    await approval.getByRole('button', { name: 'Confirm approval' }).click();
    await expect(approval).toContainText('Approved for revision 1');
    const [item] = (await host.invoke('resume', { review })).items;
    expect(item.body).toMatchObject({ kind: 'approval', question: 'approve', revision: 1 });
    expect(requests).toBe(0);
    // A refused second approval must leave the first confirmed notification intact.
    const second = page.locator('[data-question="second"]');
    await second.locator('.q-h').click();
    await second.getByRole('button', { name: 'Approve…' }).click();
    await page.route('**/decisions', (route) =>
      route.fulfill({ status: 409, json: { code: 'version', message: 'Refresh and confirm again.' } }),
    );
    await second.getByRole('button', { name: 'Confirm approval' }).click();
    await expect(page.locator('#live')).toHaveText('Refresh and confirm again.');
    await host.invoke('release', { review, lease });
    await expect.poll(messages, { timeout: 12_000 }).toHaveLength(1);
    expect(messages()[0]).toContain(`Resume Proofsheet review ${review}`);
    await expect(page.locator('#activityPill')).toContainText(/Pickup requested/i);
    await page.waitForTimeout(500);
    expect(requests).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});
