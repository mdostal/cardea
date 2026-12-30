// A carrier's key typed in the browser, from the finished screen to the secret store (PANT-3412, D110): a
// paired browser sets up a receptionist that buys its number from a carrier, the finished screen asks for that
// carrier's keys with a sentence and a link to where to get them, a wrong key is refused in plain words and can
// be typed again in place, and the right one is checked with a fake provider and stored. Nothing leaves this
// machine, and the keys are in no answer, page or log.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:service -w @cardea/operator-ui
import { secretKey } from '@cardea/conversation';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createLocalSecretBackend } from '../../receptionist/src/adapters/secrets-local.js';
import type { HomePath } from '../../receptionist/src/home/resolve.js';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { type LivePhone, livePhone } from '../../receptionist/test/support/live-phone.js';

const SLUG = 'front-desk';
/** Invented keys: the fake carrier knows the GOOD pair only, as the real one knows one account. */
const GOOD = { id: 'MASENTINELGOOD0000000', token: 'SENTINELGOODTOKEN000000000000000000000' };
const WRONG = { id: 'MASENTINELWRONG000000', token: 'SENTINELWRONGTOKEN00000000000000000000' };
const basic = (id: string, token: string) => `Basic ${Buffer.from(`${id}:${token}`).toString('base64')}`;

/** Where the keys were checked: host names only. */
const checked: string[] = [];
const provider: typeof globalThis.fetch = async (url, init) => {
  checked.push(new URL(String(url)).host);
  const auth = new Headers(init?.headers).get('authorization');
  return new Response('{}', { status: auth === basic(GOOD.id, GOOD.token) ? 200 : 401 });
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
  // A page opened before the sign-in is through would be the sign-in again.
  await page.getByRole('heading', { level: 1, name: 'Sign in' }).waitFor({ state: 'detached' });
  return page;
}

/** Fills every key box of the form with the pair, in the order the carrier lists them. */
async function type(page: Page, pair: { id: string; token: string }): Promise<void> {
  const boxes = page.locator('form.adapter-key input[type=password]');
  await boxes.first().waitFor();
  const values = [pair.id, pair.token];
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

it('a carrier key typed on the finished screen is checked, refused when wrong, and stored when right', async () => {
  const page = await signIn();
  page.setDefaultTimeout(20_000);
  const seen: string[] = [];
  page.on('response', async (response) => {
    if (new URL(response.url()).pathname.startsWith('/api/')) seen.push(await response.text().catch(() => ''));
  });

  // The phone path of the setup walk, choosing to buy a number, to the review and Create.
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('link', { name: 'Add another receptionist' }).click();
  await page.getByLabel("Assistant's name", { exact: true }).fill('Nora');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('heading', { name: 'What should they do?', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  // The business is known from the receptionist already here, so only the short name is asked (PANT-3519).
  await page.getByRole('heading', { name: 'A short name for this one', exact: true }).waitFor();
  expect(await page.getByLabel('Business or personal name').count()).toBe(0);
  await page.getByLabel('Short name', { exact: true }).fill(SLUG);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('heading', { name: 'What may each one know?', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('heading', { name: 'The AI model', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Skip for now', exact: true }).click();
  await page.getByRole('heading', { name: 'Talk to it first?', exact: true }).waitFor();
  await page.getByRole('radio', { name: 'set up the phone and the rest first' }).click();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('heading', { name: 'Phone', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Set up now', exact: true }).click();
  await page.getByRole('radio', { name: 'yes, set up a phone number' }).waitFor();
  await page.getByRole('button', { name: 'Skip to review', exact: true }).click();
  await page.getByRole('radio', { name: 'Buy a new number' }).click();
  await page.getByRole('button', { name: 'Skip to review', exact: true }).click();
  await page.getByRole('heading', { name: 'Call recording' }).waitFor();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.locator('#finished-title').waitFor();
  step('set up a receptionist that buys its number; the finished screen opened');

  // The carrier's keys have a form of their own: a sentence and a link from its descriptor, the terminal closed under At a terminal.
  const keys = page.getByRole('list', { name: 'Keys still needed' });
  const form = keys.locator('form.adapter-key').first();
  await form.waitFor();
  const text = await form.innerText();
  expect(text).toMatch(/Plivo/);
  expect(await form.getByRole('link', { name: /Where to get it/ }).count()).toBeGreaterThan(0);
  const href = await form
    .getByRole('link', { name: /Where to get it/ })
    .first()
    .getAttribute('href');
  expect(href).toMatch(/^https:\/\//);
  // PANT-3649: the terminal command sits closed under "At a terminal", never open on the page.
  const atTerminal = keys.locator('details.at-a-terminal').first();
  expect(await atTerminal.locator('summary').innerText()).toMatch(/At a terminal/);
  expect(await atTerminal.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
  expect(await atTerminal.textContent()).toMatch(/cardea /);
  expect(await keys.innerText()).not.toMatch(/cardea /);
  step(`the carrier's form asks for its keys and links to ${new URL(href ?? '').host}`);

  // A wrong key: plain words, nothing stored, and the boxes are empty to type it again.
  await type(page, WRONG);
  await form.getByRole('button', { name: /^Save key/ }).click();
  await form.locator('p.status.bad').waitFor();
  expect(await form.innerText()).toMatch(/Plivo/);
  for (const box of await form.locator('input[type=password]').all()) expect(await box.inputValue()).toBe('');
  const store = createLocalSecretBackend({ home: phone.h.home as HomePath, env: {} });
  expect(await store.read(secretKey(SLUG, 'numbers.plivo', 'AUTH_TOKEN'))).toBeUndefined();
  step('a wrong key was refused in plain words and nothing was stored');

  // The right one, in the same form: checked with the fake carrier and stored.
  await type(page, GOOD);
  await form.getByRole('button', { name: /^Save key/ }).click();
  await keys.getByText(/Saved and checked/).waitFor();
  expect(await store.read(secretKey(SLUG, 'numbers.plivo', 'AUTH_ID'))).toBe(GOOD.id);
  expect(await store.read(secretKey(SLUG, 'numbers.plivo', 'AUTH_TOKEN'))).toBe(GOOD.token);
  expect(new Set(checked)).toEqual(new Set(['api.plivo.com']));
  step('the right key was checked with the fake carrier and stored');

  // The keys are in no answer, nothing on the page and no log line.
  const everywhere = [...seen, await page.content(), phone.h.logged()].join('\n');
  for (const value of [GOOD.id, GOOD.token, WRONG.id, WRONG.token]) expect(everywhere).not.toContain(value);
  await page.context().close();
});
