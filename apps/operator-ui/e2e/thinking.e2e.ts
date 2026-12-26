// How a receptionist thinks, in a real browser on a real service (PANT-3537): setup shows the choice with its
// price, the settings page changes it with an approval given right there, and the assistants' page names both
// models. No model is called and nothing leaves this machine.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> [CARDEA_UI_E2E_SHOTS=<dir>] \
//     npx vitest run --config e2e/vitest.config.ts e2e/thinking.e2e.ts
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { secretKey } from '@cardea/conversation';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createLocalSecretBackend } from '../../receptionist/src/adapters/secrets-local.js';
import type { HomePath } from '../../receptionist/src/home/resolve.js';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { type LivePhone, livePhone } from '../../receptionist/test/support/live-phone.js';

const SHOTS = process.env.CARDEA_UI_E2E_SHOTS;
/** The receptionist being set up, and an invented key for it: the setup page waits until one is stored. */
const NEW_SLUG = 'front-desk';
const INVENTED_KEY = 'SENTINELMODELKEY0000000000000000000000';
const SIZES = { desktop: { width: 1280, height: 900 }, phone: { width: 390, height: 844 } };

let browser: Browser;
let phone: LivePhone;
beforeAll(async () => {
  browser = await chromium.launch({
    args: ['--disable-gpu'],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  phone = await livePhone();
});
afterAll(async () => {
  await browser?.close();
  await phone?.close();
});

/** The part fits both windows in both themes; with a folder given, it is photographed there. */
async function look(page: Page, name: string, part: string): Promise<void> {
  if (SHOTS !== undefined) mkdirSync(SHOTS, { recursive: true });
  for (const [size, viewport] of Object.entries(SIZES)) {
    await page.setViewportSize(viewport);
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page
        .locator(part)
        .first()
        .evaluate((element) => element.scrollIntoView({ block: 'start' }));
      await page.waitForTimeout(150);
      if (SHOTS !== undefined) await page.screenshot({ path: join(SHOTS, `${name}-${size}-${colorScheme}.png`) });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  }
  await page.setViewportSize(SIZES.desktop);
}

it('the choice is made in setup or settings, and the assistants page names both models', async () => {
  const page = await (await browser.newContext({ viewport: SIZES.desktop })).newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/`);
  await page.getByLabel('Pairing code').fill(await pairingCode(phone.h.home));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: /Assistants/ }).click();
  await page.locator('.thinks-with').first().waitFor();
  await page.waitForTimeout(500);
  expect(await page.locator('.thinks-with').first().innerText()).toMatch(/talks, .* thinks behind it/);
  await look(page, 'assistants', 'main');
  await page.getByRole('link', { name: 'Settings' }).click();

  const part = page.locator('[data-group=thinking]').first();
  await part.waitFor();
  // The page fades in over the last one.
  await page.waitForTimeout(500);
  expect(await part.getAttribute('data-now')).toBe('layered');
  expect(await part.innerText()).toMatch(/thinks behind it/);
  await look(page, 'settings', '[data-group=thinking]');

  await part.getByRole('radio', { name: /Quick only/ }).check();
  await part.getByRole('button', { name: 'Ask for approval' }).click();
  await part.locator('.pending-approval').waitFor();
  await look(page, 'settings-waiting', '[data-group=thinking]');
  expect(await part.getAttribute('data-now')).toBe('layered');
  await part.getByRole('button', { name: /approve/i }).click();
  await page.locator('[data-group=thinking][data-now=quick]').first().waitFor();

  await page.getByRole('link', { name: /Assistants/ }).click();
  await page.locator('.thinks-with').first().waitFor();
  expect(await page.locator('.thinks-with').first().innerText()).toMatch(/does the talking and the thinking/);
  await page.context().close();
});

it('setup offers it with the model', async () => {
  const secrets = createLocalSecretBackend({ home: phone.h.home as HomePath, env: {} });
  await secrets.write(secretKey(NEW_SLUG, 'llm.google', 'API_KEY'), INVENTED_KEY);
  const page = await (await browser.newContext({ viewport: SIZES.desktop })).newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/`);
  await page.getByLabel('Pairing code').fill(await pairingCode(phone.h.home));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('link', { name: 'Set up another receptionist' }).click();
  await page.getByLabel("Assistant's name", { exact: true }).fill('Nora');
  const next = page.getByRole('button', { name: 'Next', exact: true });
  await next.click();
  await page.getByRole('heading', { name: 'What should they do?', exact: true }).waitFor();
  await next.click();
  await page.getByLabel('Business or personal name', { exact: true }).fill('Example Studio');
  await page.getByLabel('Short name', { exact: true }).fill(NEW_SLUG);
  await next.click();
  await page.getByRole('heading', { name: 'What may each one know?', exact: true }).waitFor();
  await next.click();
  await page.getByRole('heading', { name: 'The AI model', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Set up now', exact: true }).click();
  const choice = page.getByRole('radio', { name: /deep thinker/ }).first();
  for (let turn = 0; turn < 6 && !(await choice.isVisible()); turn += 1) {
    await next.click();
    await page.waitForTimeout(700);
  }
  expect(await choice.isChecked()).toBe(true);
  await look(page, 'setup', 'form.step-form');
  await page.context().close();
});
