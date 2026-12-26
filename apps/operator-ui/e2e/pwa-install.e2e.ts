import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { expect, it } from 'vitest';
import { DEFAULT_UI_DIST } from '../../receptionist/src/control/ui/static.js';
import { initialised, uiServer } from '../../receptionist/test/control/ui/support.js';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { livePhone } from '../../receptionist/test/support/live-phone.js';

it('S12.01 and S12.02: Chromium accepts the app and opens only the shell offline', async () => {
  const phone = await livePhone();
  try {
    const browser = await chromium.launch({
      args: ['--disable-gpu'],
      executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
    });
    try {
      const page = await browser.newPage();
      const context = page.context();
      const origin = new URL(phone.operatorUrl);
      await page.goto(new URL('/ui/', origin).href);
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
      });
      await page.reload();
      await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
      const session = await context.newCDPSession(page);
      expect((await session.send('Page.getInstallabilityErrors')).installabilityErrors).toEqual([]);

      await page.getByLabel('Pairing code').fill(await pairingCode(phone.h.home));
      const answer = page.waitForResponse((r) => new URL(r.url()).pathname.startsWith('/api/') && r.ok());
      await page.getByRole('button', { name: 'Sign in' }).click();
      expect((await answer).headers()['cache-control']).toBe('no-store');
      await page.locator('.shell-top .shell-who, .shell-top > label select').waitFor();
      await context.setOffline(true);
      await page.reload();
      const dialog = page.getByRole('dialog', { name: 'Offline' });
      await dialog.waitFor({ timeout: 10000 });
      expect(await dialog.textContent()).toContain(origin.host);
      const paths = await page.evaluate(async () => {
        const keys = await caches.keys();
        const entries = await Promise.all(keys.map(async (key) => (await caches.open(key)).keys()));
        return entries.flat().map((request) => new URL(request.url).pathname);
      });
      expect(paths).toContain('/ui/index.html');
      expect(paths.filter((path) => path.startsWith('/api/'))).toEqual([]);
    } finally {
      await browser.close();
    }
  } finally {
    await phone.close();
  }
});

it('PANT-3554: updates untouched and legacy windows but waits for consent in a used window', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'update-'));
  cpSync(DEFAULT_UI_DIST, dist, { recursive: true });
  const sw = join(dist, 'sw.js');
  const current = readFileSync(sw);
  writeFileSync(sw, '// previous worker');
  const server = uiServer(await initialised(), { dist });
  const origin = await server.listen({ host: '127.0.0.1', port: 0 });
  const browser = await chromium.launch({
    args: ['--disable-gpu'],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  try {
    const context = await browser.newContext();
    const active = await context.newPage();
    await active.goto(`${origin}/ui/`);
    await active.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await active.reload();
    const input = active.getByLabel('Pairing code');
    await input.fill('123');
    const idle = await context.newPage();
    await idle.goto(`${origin}/ui/`);
    const legacy = await context.newPage();
    const url = `${origin}/ui/settings/setup?from=old`;
    await legacy.route(url, (route) => route.fulfill({ contentType: 'text/html', body: 'Old page' }), { times: 1 });
    await legacy.goto(url);
    expect(await legacy.textContent('body')).toBe('Old page');

    writeFileSync(sw, current);
    const refreshed = idle.waitForEvent('load', { timeout: 15000 });
    await active.evaluate(async () => {
      await (await navigator.serviceWorker.ready).update();
    });
    await refreshed;
    await legacy.getByLabel('Pairing code').waitFor({ timeout: 15000 });
    expect(legacy.url()).toBe(url);
    expect(await input.inputValue()).toBe('123');
    // Once migrated, even a page unable to acknowledge the probe must stay put.
    await active.evaluate(() => {
      navigator.serviceWorker.addEventListener('message', (event) => event.stopImmediatePropagation(), true);
    });
    writeFileSync(sw, `${current}\n// next version`);
    const next = idle.waitForEvent('load', { timeout: 15000 });
    await active.evaluate(async () => {
      await (await navigator.serviceWorker.ready).update();
    });
    await next;
    expect(await input.inputValue()).toBe('123');
    expect(await active.getByText('Cardea was updated.').count()).toBe(1);
    await Promise.all([active.waitForEvent('load'), active.getByRole('button', { name: 'Load new version' }).click()]);
    expect(await input.inputValue()).toBe('');
  } finally {
    await browser.close();
    await server.close();
  }
});
