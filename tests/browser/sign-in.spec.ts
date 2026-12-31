import { expect, test, type Page } from '@playwright/test';
import { openOutbox } from './panel.ts';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'ps-tab-'));
  const home = join(root, 'state');
  mkdirSync(home, { mode: 0o700 });
  const { startHost } = await import('../../packages/host/src/index.ts');
  const host = await startHost({ root: home, port: 0 });
  const packet = JSON.parse(readFileSync('docs/tech/packet.example.json', 'utf8'));
  packet.assets = [];
  packet.documents[0].blocks = [packet.documents[0].blocks[0]];
  const open = async (name: string) => {
    const path = join(root, `${name}.json`);
    writeFileSync(path, JSON.stringify(packet));
    const { url } = await host.invoke('open', { path, workspace: root, watch: false, fresh: true });
    return { url: url as string, address: (url as string).split('#')[0] };
  };
  const close = async () => {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  };
  return { open, close };
}

const title = (page: Page) => page.locator('#doc h1');
const stamp = (page: Page) => page.locator('.gate-stamp');
const stored = (page: Page) =>
  page.evaluate(async () => {
    const key = Object.keys(sessionStorage).find((k) => sessionStorage[k].includes('"bearer"'));
    if (!key) return null;
    // Keep credentials out of assertion output even on failure.
    const bytes = new TextEncoder().encode(sessionStorage[key]);
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join('.');
  });

test('a used link or bare address continues the review while a tab is signed in', async ({
  page,
  context,
}) => {
  const { open, close } = await setup();
  try {
    const { url, address } = await open('one');
    const other = await open('two');
    await page.goto(url);
    await expect(title(page)).toHaveText('History policy');
    const session = await stored(page);
    expect(session).not.toBeNull();

    for (const target of [url, address]) {
      const tab = await context.newPage();
      await tab.goto(target);
      await expect(title(tab)).toHaveText('History policy');
      expect(tab.url()).not.toContain('grant=');
      expect(await stored(tab)).toBe(session);
      await openOutbox(tab);
      await tab.locator('#obMsg').fill('Sent from the second tab');
      await tab.locator('#obSend').click();
      await expect(tab.locator('.turn[data-batch]').last()).toContainText('Waiting for the agent');
      await openOutbox(tab);
      await expect(tab.locator('#obMsg')).toHaveValue('');
      await tab.close();
    }

    // The same tab continues its own sign-in.
    await page.goto('about:blank');
    await page.goto(url);
    await expect(title(page)).toHaveText('History policy');
    expect(await stored(page)).toBe(session);

    // Another review never receives it.
    const stranger = await context.newPage();
    await stranger.goto(other.address);
    await expect(stamp(stranger)).toHaveText('Sign-In Needed');
    expect(await stored(stranger)).toBeNull();
  } finally {
    await context.close();
    await close();
  }
});

test('a used link says so when no tab is signed in or the browser differs', async ({ page, context }) => {
  const { open, close } = await setup();
  const elsewhere = await context.browser()!.newContext();
  try {
    const { url } = await open('one');
    await page.goto(url);
    await expect(title(page)).toHaveText('History policy');
    const foreign = await elsewhere.newPage();
    await foreign.goto(url);
    await expect(stamp(foreign)).toHaveText('Link Already Used');

    const tab = await context.newPage();
    await page.close();
    await tab.goto(url);
    await expect(stamp(tab)).toHaveText('Link Already Used');
    expect(await stored(tab)).toBeNull();
  } finally {
    await elsewhere.close();
    await context.close();
    await close();
  }
});

test('sharing requires verified State and a failed exchange only falls back on 401', async ({
  page,
  context,
}) => {
  const { open, close } = await setup();
  try {
    const { url, address } = await open('one');
    await page.route('**/state*', (route) => route.fulfill({ status: 503 }));
    await page.goto(url);
    await expect(stamp(page)).toHaveText('Host Offline');
    expect(await stored(page)).not.toBeNull();

    const tab = await context.newPage();
    await tab.goto(address);
    await expect(stamp(tab)).toHaveText('Sign-In Needed');
    expect(await stored(tab)).toBeNull();

    await page.bringToFront();
    await page.unroute('**/state*');
    await page.reload();
    await expect(title(page)).toHaveText('History policy');
    await tab.bringToFront();
    await tab.route('**/exchange', (route) =>
      route.fulfill({ status: 503, json: { message: 'Exchange unavailable' } }),
    );
    await tab.goto('about:blank');
    await tab.goto(url);
    await expect(tab.getByRole('alert')).toHaveText('Exchange unavailable');
    expect(await stored(tab)).toBeNull();
  } finally {
    await context.close();
    await close();
  }
});

test('sandboxed content cannot ask for the sign-in', async ({ page, context }) => {
  const { open, close } = await setup();
  try {
    const { url, address } = await open('one');
    await page.goto(url);
    await expect(title(page)).toHaveText('History policy');
    const probe = await context.newPage();
    await probe.route('**/probe*', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: route.request().url().endsWith('frame')
          ? `<script>
              const id = 'a'.repeat(32), name = 'proofsheet:${address.split('/').pop()}:sign-in';
              const reply = new BroadcastChannel(name + ':' + id);
              reply.onmessage = () => parent.postMessage('answered', '*');
              new BroadcastChannel(name).postMessage(id);
              setTimeout(() => parent.postMessage('silent', '*'), 1000);
            </script>`
          : '<p>probe</p>',
      }),
    );
    await probe.goto(new URL('/probe', url).href);
    const ask = (sandbox: string) =>
      probe.evaluate(
        (flags) =>
          new Promise((resolve) => {
            addEventListener('message', (e) => resolve(e.data), { once: true });
            const frame = document.createElement('iframe');
            frame.setAttribute('sandbox', flags);
            frame.src = '/probe-frame';
            document.body.replaceChildren(frame);
          }),
        sandbox,
      );
    // The first ask proves the probe itself works.
    expect(await ask('allow-scripts allow-same-origin')).toBe('answered');
    expect(await ask('allow-scripts')).toBe('silent');
  } finally {
    await context.close();
    await close();
  }
});
