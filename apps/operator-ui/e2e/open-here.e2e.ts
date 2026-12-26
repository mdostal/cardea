// PANT-3561: a person opens the page on the computer Cardea runs on and is in, with no code, on the real service.
import { chromium } from 'playwright-core';
import { expect, it } from 'vitest';
import { livePhone } from '../../receptionist/test/support/live-phone.js';

it('opens signed in on this computer, and stays out after Sign out until the button', async () => {
  const phone = await livePhone({ env: { CARDEA_UI_SIGN_IN: '' } });
  try {
    const browser = await chromium.launch({
      args: ['--disable-gpu'],
      executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
    });
    try {
      const page = await browser.newPage();
      await page.goto(`${new URL(phone.operatorUrl).origin}/ui/`);
      await page.locator('.shell-top .shell-who').waitFor();
      expect(await page.getByLabel('Pairing code').count()).toBe(0);

      await page.locator('.account > summary').click();
      await page.getByRole('button', { name: 'Sign out', exact: true }).click({ noWaitAfter: true });
      await page.getByRole('button', { name: 'Open Cardea' }).click();
      await page.locator('.shell-top .shell-who').waitFor();
    } finally {
      await browser.close();
    }
  } finally {
    await phone.close();
  }
});
