import { chromium } from 'playwright-core';
import { expect, it } from 'vitest';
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
