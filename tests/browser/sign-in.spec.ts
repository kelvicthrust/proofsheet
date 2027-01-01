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
const stored = (page: Page, where: 'sessionStorage' | 'localStorage' = 'sessionStorage') =>
  page.evaluate(async (where) => {
    const storage = window[where];
    const key = Object.keys(storage).find((k) => storage[k].includes('"bearer"'));
    if (!key) return null;
    // Keep credentials out of assertion output even on failure.
    const bytes = new TextEncoder().encode(storage[key]);
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join('.');
  }, where);
/** Changes the sign-in this browser remembers, without returning it. */
const alter = (page: Page, patch: Record<string, string>) =>
  page.evaluate((patch) => {
    // The shell keeps panel settings here too.
    for (const key of Object.keys(localStorage).filter((k) => localStorage[k].includes('"bearer"')))
      localStorage[key] = JSON.stringify({ ...JSON.parse(localStorage[key]), ...patch });
  }, patch);

test('a used link or bare address continues the review in another tab', async ({ page, context }) => {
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

test('closing every tab keeps the sign-in, and only in that browser', async ({ page, context }) => {
  const { open, close } = await setup();
  const elsewhere = await context.browser()!.newContext();
  try {
    const { url, address } = await open('one');
    await page.goto(url);
    await expect(title(page)).toHaveText('History policy');
    const session = await stored(page);
    const foreign = await elsewhere.newPage();
    await foreign.goto(url);
    await expect(stamp(foreign)).toHaveText('Link Already Used');
    await page.close();

    for (const target of [address, url]) {
      const tab = await context.newPage();
      await tab.goto(target);
      await expect(title(tab)).toHaveText('History policy');
      expect(tab.url()).not.toContain('grant=');
      expect(await stored(tab)).toBe(session);
      await tab.close();
    }
  } finally {
    await elsewhere.close();
    await context.close();
    await close();
  }
});

test('an expired or refused sign-in is forgotten, and a newer one is not', async ({ page, context }) => {
  const { open, close } = await setup();
  try {
    const { url, address } = await open('one');
    const other = await open('two');
    await page.goto(url);
    await expect(title(page)).toHaveText('History policy');

    // The host refuses this one. Only the tab that used it is signed out.
    await alter(page, { bearer: 'A'.repeat(43) });
    const bad = await stored(page, 'localStorage');
    const refused = await context.newPage();
    await refused.goto(address);
    await expect(stamp(refused)).toHaveText('Link Expired');
    expect(await stored(refused)).toBeNull();
    // The open tab may have saved its own again by now.
    expect(await stored(refused, 'localStorage')).not.toBe(bad);
    await page.reload();
    await expect(title(page)).toHaveText('History policy');
    expect(await stored(page, 'localStorage')).toBe(await stored(page));

    // A tab whose own sign-in is refused leaves the newer one that another tab saved.
    await refused.evaluate(
      ([key, value]) => sessionStorage.setItem(key!, value!),
      await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find((k) => sessionStorage[k].includes('"bearer"'))!;
        return [key, JSON.stringify({ ...JSON.parse(sessionStorage[key]!), bearer: 'B'.repeat(43) })];
      }),
    );
    await refused.goto('about:blank');
    await refused.goto(address);
    await expect(stamp(refused)).toHaveText('Link Expired');
    expect(await stored(refused, 'localStorage')).toBe(await stored(page));

    // Opening any review clears expired sign-ins for all of them.
    await page.close();
    await alter(refused, { expiresAt: new Date(Date.now() - 1000).toISOString() });
    const late = await context.newPage();
    await late.goto(other.address);
    await expect(stamp(late)).toHaveText('Sign-In Needed');
    expect(await stored(late, 'localStorage')).toBeNull();
    await late.goto(address);
    await expect(stamp(late)).toHaveText('Sign-In Needed');
  } finally {
    await context.close();
    await close();
  }
});

test('a sign-in expiring during State verification is removed from both stores', async ({
  page,
  context,
}) => {
  const { open, close } = await setup();
  try {
    const { url } = await open('one');
    await page.goto(url);
    await expect(title(page)).toHaveText('History policy');
    expect(await stored(page, 'localStorage')).not.toBeNull();

    const tab = await context.newPage();
    const address = page.url();
    await page.close();
    await tab.route('**/state*', async (route) => {
      // The browser selected the remembered sign-in before the host checked its expiry.
      await tab.clock.setFixedTime(new Date(Date.now() + 13 * 60 * 60_000));
      await route.fulfill({ status: 401 });
    });
    await tab.goto(address);
    await expect(stamp(tab)).toHaveText('Link Expired');
    expect(await stored(tab)).toBeNull();
    expect(await stored(tab, 'localStorage')).toBeNull();
  } finally {
    await context.close();
    await close();
  }
});

test('a browser that blocks storage still opens the review', async ({ page, context }) => {
  const { open, close } = await setup();
  try {
    await page.addInitScript(() =>
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw new DOMException('Blocked', 'SecurityError');
        },
      }),
    );
    await page.goto((await open('one')).url);
    await expect(title(page)).toHaveText('History policy');
    await page.reload();
    await expect(title(page)).toHaveText('History policy');
  } finally {
    await context.close();
    await close();
  }
});

test('only a verified sign-in is remembered, and a failed exchange only falls back on 401', async ({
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
    expect(await stored(page, 'localStorage')).toBeNull();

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

test('sandboxed content cannot read the sign-in', async ({ page, context }) => {
  const { open, close } = await setup();
  try {
    const { url } = await open('one');
    await page.goto(url);
    await expect(title(page)).toHaveText('History policy');
    const probe = await context.newPage();
    await probe.route('**/probe*', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: route.request().url().endsWith('frame')
          ? `<script>
              let found = 'refused';
              try { found = Object.values(localStorage).some((v) => v.includes('"bearer"')) ? 'found' : 'empty'; } catch {}
              parent.postMessage(found, '*');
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
    expect(await ask('allow-scripts allow-same-origin')).toBe('found');
    expect(await ask('allow-scripts')).toBe('refused');
  } finally {
    await context.close();
    await close();
  }
});
