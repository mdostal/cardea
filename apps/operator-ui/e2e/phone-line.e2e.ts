// Settings > Phone line on a rehearsal copy (PANT-3453, D110): a paired browser gives a receptionist without a
// phone its line against the running service. It picks the phone company and pastes its keys (a wrong one is
// refused in plain words, the right one checked with a fake provider), lists numbers with their monthly price from
// the fake carrier, buys one only on the step that names the number and the price, and restarts Cardea from the
// page. Nothing leaves this machine, and the keys are in no answer, page or log.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npx vitest run --config apps/operator-ui/e2e/vitest.config.ts apps/operator-ui/e2e/phone-line.e2e.ts
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { type LivePhone, livePhone, OTHER_SLUG } from '../../receptionist/test/support/live-phone.js';

/** Invented keys: the fake carrier knows the GOOD pair only, as the real one knows one account. */
const GOOD = { sid: 'ACSENTINELGOOD000000000000000000000', token: 'SENTINELGOODTOKEN000000000000000' };
const WRONG = { sid: 'ACSENTINELWRONG00000000000000000000', token: 'SENTINELWRONGTOKEN00000000000000' };
const basic = (id: string, token: string) => `Basic ${Buffer.from(`${id}:${token}`).toString('base64')}`;

const provider: typeof globalThis.fetch = async (_url, init) => {
  const auth = new Headers(init?.headers).get('authorization');
  return new Response('{}', { status: auth === basic(GOOD.sid, GOOD.token) ? 200 : 401 });
};

let browser: Browser;
let phone: LivePhone;
const step = (text: string) => process.stdout.write(`  - ${text}\n`);

beforeAll(async () => {
  browser = await chromium.launch({
    args: ['--disable-gpu'],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  phone = await livePhone({ keyCheckFetch: provider });
});
afterAll(async () => {
  await browser?.close();
  await phone?.close();
});

async function signIn(): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/`);
  await page.getByLabel('Pairing code').fill(await pairingCode(phone.h.home));
  await page.getByRole('button', { name: 'Sign in' }).click();
  return page;
}

async function typeKeys(page: Page, pair: { sid: string; token: string }): Promise<void> {
  const boxes = page.locator('form.phone-carrier input[type=password]');
  await boxes.first().waitFor();
  const values = [pair.sid, pair.token];
  for (let at = 0; at < (await boxes.count()); at += 1) {
    // Playwright's own error would name the value it typed, so it is not passed on.
    await boxes
      .nth(at)
      .fill(values[at] ?? '')
      .catch(() => {
        throw new Error('the key could not be typed');
      });
  }
}

it('gives a receptionist its phone line from the page: company, keys, a priced number, Buy, restart', async () => {
  const page = await signIn();
  page.setDefaultTimeout(20_000);
  const seen: string[] = [];
  page.on('response', async (response) => {
    if (new URL(response.url()).pathname.startsWith('/api/')) seen.push(await response.text().catch(() => ''));
  });

  await page.getByRole('combobox').first().selectOption(OTHER_SLUG);
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('link', { name: 'Phone line', exact: true }).click();
  await page.getByRole('heading', { name: 'Phone line', exact: true }).waitFor();
  const company = page.locator('form.phone-carrier');
  await company.getByRole('combobox').selectOption('twilio');
  step('Settings > Phone line opened for a receptionist without a phone');

  await typeKeys(page, WRONG);
  await company.getByRole('button', { name: 'Save and check' }).click();
  await company.locator('p.status.bad').waitFor();
  expect(await company.innerText()).toMatch(/Twilio/);
  for (const box of await company.locator('input[type=password]').all()) expect(await box.inputValue()).toBe('');
  step('a wrong key was refused in plain words and the boxes emptied');

  await typeKeys(page, GOOD);
  await company.getByRole('button', { name: 'Save and check' }).click();
  await page.getByRole('button', { name: 'Show numbers' }).click();
  const offers = page.getByRole('list', { name: 'Numbers on offer' });
  await offers.waitFor();
  const listed = await offers.innerText();
  expect(listed).toMatch(/a month|price on request/);
  // The first receptionist's number is in the account, and is offered to no other receptionist.
  expect(listed).not.toContain('+14155550100');
  step(`the carrier offered numbers: ${listed.split('\n')[0]}`);

  // Choosing buys nothing; the next step names the number and its price, and only its Buy press buys.
  const before = phone.h.twilio.calls('incoming.create').length;
  await offers
    .getByRole('button', { name: /^Choose / })
    .first()
    .click();
  const confirm = page.getByRole('region', { name: 'Confirm the number' });
  const named = await confirm.innerText();
  expect(named).toMatch(/Buy \+\d+ for /);
  expect(phone.h.twilio.calls('incoming.create')).toHaveLength(before);
  await confirm.getByRole('button', { name: /^Buy / }).click();
  await page.getByText(/^Bought \+\d+/).waitFor();
  expect(phone.h.twilio.calls('incoming.create')).toHaveLength(before + 1);
  await page.getByText(new RegExp(`^${OTHER_SLUG} answers \\+\\d+`)).waitFor();
  step(`bought on its own press: ${named.split('\n').find((line) => line.startsWith('Buy')) ?? ''}`);

  // Restart: done here when Cardea runs as its service, or the page says how.
  await page.getByRole('button', { name: 'Restart Cardea' }).click();
  const outcome = page.locator('section.phone-restart p.status');
  await outcome.first().waitFor();
  step(`restart: ${await outcome.first().innerText()}`);

  const everywhere = [...seen, await page.content(), phone.h.logged()].join('\n');
  for (const value of [GOOD.sid, GOOD.token, WRONG.sid, WRONG.token]) expect(everywhere).not.toContain(value);
  await page.context().close();
});
