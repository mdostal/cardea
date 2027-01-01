// Connecting Cal.com and Calendly on the page (PANT-3608, D49), start to end in a signed-in browser against the real
// service: from the Calendar page, a wrong key is refused in plain words, the right one shows the account's own event
// types, hours and next free times, one click connects it, and the page says what happens next instead of asking
// again. Then the same receptionist moves to Calendly. The two services are fakes behind the real adapters; no key is
// in an answer, on the page or in a log line.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:service -w @cardea/operator-ui
//   CARDEA_UI_E2E_SHOTS=<folder> also leaves screenshots.
import { join } from 'node:path';
import { secretKey } from '@cardea/conversation';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createLocalSecretBackend } from '../../receptionist/src/adapters/secrets-local.js';
import type { HomePath } from '../../receptionist/src/home/resolve.js';
import { receptionistSettings } from '../../receptionist/src/settings/service.js';
import type { Slug } from '../../receptionist/src/store/slug.js';
import { bookingAccounts, CALCOM_KEY, CALENDLY_TOKEN } from '../../receptionist/test/support/booking-accounts.js';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { SLUG } from '../../receptionist/test/support/fake-providers.js';
import { type LivePhone, livePhone } from '../../receptionist/test/support/live-phone.js';

const WRONG_KEY = 'calcom-test-key-WRONG0SENTINEL00000000001';
const shots = process.env.CARDEA_UI_E2E_SHOTS;
const step = (text: string) => process.stdout.write(`  - ${text}\n`);

let browser: Browser;
let phone: LivePhone;
const accounts = bookingAccounts();

beforeAll(async () => {
  browser = await chromium.launch({
    args: ['--disable-gpu'],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  phone = await livePhone({ adapters: accounts.adapters });
});
afterAll(async () => {
  await browser?.close();
  await phone?.close();
});

const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
};
const bookingNow = async () => {
  const read = await receptionistSettings(phone.h.home as HomePath, SLUG as Slug);
  if (!read.ok) throw new Error('the settings could not be read');
  const { document } = read.settings;
  return { adapter: document.adapters.booking, booking: document.booking };
};

it('Cal.com and then Calendly are connected on the page, from a pasted key to the free times callers get', async () => {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  page.setDefaultTimeout(20_000);
  const seen: string[] = [];
  page.on('response', async (response) => {
    if (new URL(response.url()).pathname.startsWith('/api/')) seen.push(await response.text().catch(() => ''));
  });
  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/`);
  await page.getByLabel('Pairing code').fill(await pairingCode(phone.h.home));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Calendar', exact: true }).first().click();
  await page
    .getByRole('link', { name: /Connect .*calendar/i })
    .first()
    .click();
  await page.getByRole('heading', { level: 1, name: 'Connect your calendar' }).waitFor();
  const choices = page.getByRole('radio');
  await choices.first().waitFor();
  expect(await page.locator('label.opt').first().textContent()).toContain('Cal.com');
  step('from Calendar to the page that connects it, Cal.com first');

  await page.getByRole('radio', { name: /^Cal\.com/ }).check();
  await shot(page, 'calendar-1-key');
  await page.getByLabel(/Cal\.com API key/).fill(WRONG_KEY);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByText(/did not accept that key/).waitFor();
  expect((await bookingNow()).adapter).toBeNull();
  step('a wrong key is refused in place and nothing is stored');

  await page.getByLabel(/Cal\.com API key/).fill(CALCOM_KEY);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('heading', { name: 'What can callers book?' }).waitFor();
  await page.getByText(/Mon to Fri 10:00 to 16:30/).waitFor();
  await page.getByRole('radio', { name: /Intro call/ }).check();
  await page.locator('.booking-times li').first().waitFor();
  expect(await page.locator('.booking-times li').count()).toBeGreaterThan(1);
  await shot(page, 'calendar-2-event');
  await page.getByRole('button', { name: 'Use this for bookings' }).click();
  await page.getByRole('heading', { name: 'Your calendar is connected' }).waitFor();
  await shot(page, 'calendar-3-done');
  expect(await bookingNow()).toMatchObject({
    adapter: { id: 'booking.calcom' },
    booking: { mode: 'hold', event_type: '101', time_zone: 'America/Chicago' },
  });
  step('the event types, hours and next free times are the account’s own, and one click connects it');

  // Opening it again says that it is connected; it does not start the same steps over.
  await page.reload();
  await page.getByText('Cal.com is connected.').waitFor();

  await page.getByRole('radio', { name: /^Calendly/ }).check();
  await page.locator('form.model-key input[type="password"]').fill(CALENDLY_TOKEN);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('radio', { name: /First chat/ }).check();
  await page.locator('.booking-times li').first().waitFor();
  await page.getByRole('button', { name: 'Use this for bookings' }).click();
  await page.getByRole('heading', { name: 'Your calendar is connected' }).waitFor();
  expect(await bookingNow()).toMatchObject({ adapter: { id: 'booking.calendly' }, booking: { mode: 'hold' } });
  await page.getByRole('link', { name: 'Open Calendar' }).click();
  await page
    .getByText(/Calendly/)
    .first()
    .waitFor();
  await shot(page, 'calendar-4-calendar');
  step('the same receptionist moves to Calendly the same way');

  const store = createLocalSecretBackend({ home: phone.h.home as HomePath, env: {} });
  expect(await store.read(secretKey(SLUG, 'booking.calendly', 'PERSONAL_ACCESS_TOKEN'))).toBe(CALENDLY_TOKEN);
  const everywhere = [...seen, await page.content(), phone.h.logged()].join('\n');
  for (const value of [WRONG_KEY, CALCOM_KEY, CALENDLY_TOKEN]) expect(everywhere).not.toContain(value);
  await page.context().close();
});
