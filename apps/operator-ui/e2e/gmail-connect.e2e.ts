// Connecting Gmail from the browser, no terminal (PANT-3413, D110): an API token asks to connect Gmail, a paired
// browser opens Approvals, types the Google client id and secret with Approve and is sent to Google's consent page
// in that same browser. A fake Google (a route in this headless browser, and a fake token address on the service)
// first says no, which leaves the change waiting with a plain message, then allows it: the operator listener takes
// the code, trades it with the PKCE verifier and stores the grant. Nothing leaves this machine, nothing opens on the
// desktop, and the secret, the code and the tokens are in no answer, page or log.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:service -w @cardea/operator-ui
import { createHash } from 'node:crypto';
import { secretKey } from '@cardea/conversation';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { GOOGLE_TOKEN_URL } from '../../receptionist/src/adapters/calendar/google/settings.js';
import { createGmail, gmailDescriptor } from '../../receptionist/src/adapters/channel/gmail/descriptor.js';
import { createLocalSecretBackend } from '../../receptionist/src/adapters/secrets-local.js';
import type { HomePath } from '../../receptionist/src/home/resolve.js';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { SLUG } from '../../receptionist/test/support/fake-providers.js';
import { type LivePhone, livePhone } from '../../receptionist/test/support/live-phone.js';

/** Invented values: the fake Google knows these only. */
const CLIENT_ID = '1234-sentinel.apps.googleusercontent.com';
const CLIENT_SECRET = 'google-test-secret-SENTINEL0E2E0SECRET000000';
const CODE = '4/SENTINEL0E2E0CODE00000000000000';
const REFRESH = '1//SENTINEL0E2E0REFRESH0000000000';
const ACCESS = 'test-access-SENTINEL0E2E0ACCESS000000000';
const SCOPES = 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The challenges Google's consent page was shown, so its token address can check the verifier against them. */
const challenges: string[] = [];
/** The codes traded at Google's token address. */
const tokenAsked: string[] = [];
const google: typeof globalThis.fetch = async (url, init) => {
  const address = new URL(String(url));
  // Once connected, the channel itself reads the (empty) fake mailbox with the stored grant.
  if (address.host === 'gmail.googleapis.com') {
    return address.pathname.endsWith('/profile')
      ? json({ emailAddress: 'desk@example.test', historyId: '1' })
      : json({ historyId: '1', history: [], messages: [] });
  }
  if (String(url) !== GOOGLE_TOKEN_URL) return json({}, 404);
  const form = new URLSearchParams(String(init?.body));
  if (form.get('grant_type') === 'refresh_token') {
    return form.get('refresh_token') === REFRESH
      ? json({ access_token: ACCESS, expires_in: 3600, token_type: 'Bearer', scope: SCOPES })
      : json({ error: 'invalid_grant' }, 400);
  }
  tokenAsked.push(form.get('code') ?? '');
  const challenge = createHash('sha256')
    .update(form.get('code_verifier') ?? '')
    .digest('base64url');
  const good =
    form.get('code') === CODE &&
    form.get('client_id') === CLIENT_ID &&
    form.get('client_secret') === CLIENT_SECRET &&
    challenges.includes(challenge);
  return new Response(
    JSON.stringify(
      good
        ? { access_token: ACCESS, refresh_token: REFRESH, scope: SCOPES, expires_in: 3600, token_type: 'Bearer' }
        : { error: 'invalid_grant' },
    ),
    { status: good ? 200 : 400, headers: { 'content-type': 'application/json' } },
  );
};

let browser: Browser;
let phone: LivePhone;
const step = (text: string) => process.stdout.write(`  - ${text}\n`);

beforeAll(async () => {
  browser = await chromium.launch({
    args: ['--disable-gpu'],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  // The consent's token trade (the person routes) and the connected channel both reach the same fake Google.
  const gmail = {
    ...gmailDescriptor,
    create: (...[scope, settings, ctx]: Parameters<typeof createGmail>) =>
      createGmail(scope, settings, ctx, { fetchImpl: google }),
  };
  phone = await livePhone({ keyCheckFetch: google, adapters: [gmail] });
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

/** Google's consent page, faked in this browser: it sends the person back with a code, or with `access_denied`. */
async function fakeConsent(page: Page, answer: 'allow' | 'deny'): Promise<string[]> {
  const shown: string[] = [];
  await page.unroute('https://accounts.google.com/**');
  await page.route('https://accounts.google.com/**', async (route) => {
    const asked = new URL(route.request().url());
    shown.push(asked.href);
    challenges.push(asked.searchParams.get('code_challenge') ?? '');
    const back = new URL(asked.searchParams.get('redirect_uri') ?? '');
    back.searchParams.set('state', asked.searchParams.get('state') ?? '');
    if (answer === 'allow') back.searchParams.set('code', CODE);
    else back.searchParams.set('error', 'access_denied');
    await route.fulfill({ status: 302, headers: { location: back.href } });
  });
  return shown;
}

async function approveWithKeys(page: Page): Promise<void> {
  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/approvals`);
  const card = page.locator('.approve-here').first();
  await card.getByLabel(/client id/i).fill(CLIENT_ID);
  await card
    .getByLabel(/client secret/i)
    .fill(CLIENT_SECRET)
    .catch(() => {
      throw new Error('the secret could not be typed');
    });
  await card.getByRole('button', { name: /^Approve/ }).click();
}

it('Gmail is connected from the browser through a fake Google consent, after one refusal', async () => {
  const asked = await phone.api('channels.connect', {
    slug: SLUG,
    adapter: 'channel.gmail',
    settings: { operator: 'Sam Operator', organisation: 'Example Studio' },
  });
  expect(asked.status, JSON.stringify(asked.body)).toBe(202);
  step('an API token asked to connect Gmail; it waits for a person');

  const page = await signIn();
  page.setDefaultTimeout(20_000);
  const seen: string[] = [];
  page.on('response', async (response) => {
    if (new URL(response.url()).pathname.startsWith('/api/')) seen.push(await response.text().catch(() => ''));
  });
  await page.getByRole('link', { name: 'Approvals' }).first().waitFor();

  // First Google says no: a plain message, nothing stored, and the change still waits.
  const refused = await fakeConsent(page, 'deny');
  await approveWithKeys(page);
  await page.getByText(/did not allow it, or you cancelled/).waitFor();
  expect(refused).toHaveLength(1);
  const consent = new URL(refused[0] ?? '');
  expect(consent.origin).toBe('https://accounts.google.com');
  expect(consent.searchParams.get('client_id')).toBe(CLIENT_ID);
  expect(consent.searchParams.get('code_challenge_method')).toBe('S256');
  expect(consent.searchParams.get('redirect_uri')).toBe(`${new URL(phone.operatorUrl).origin}/api/v1/ui/google/return`);
  const store = createLocalSecretBackend({ home: phone.h.home as HomePath, env: {} });
  expect(await store.read(secretKey(SLUG, 'channel.gmail', 'GMAIL_GRANT'))).toBeUndefined();
  step('Google said no: the page said so in plain words and nothing was stored');

  // Back to Cardea, and again: Google allows it, and the grant is stored.
  await page.getByRole('link', { name: 'Back to Cardea' }).click();
  const allowed = await fakeConsent(page, 'allow');
  await approveWithKeys(page);
  await page.getByText(/Gmail is connected/).waitFor();
  expect(allowed).toHaveLength(1);
  expect(tokenAsked).toEqual([CODE]);
  expect(await store.read(secretKey(SLUG, 'channel.gmail', 'GMAIL_GRANT'))).toBe(REFRESH);
  expect(await store.read(secretKey(SLUG, 'channel.gmail', 'CLIENT_SECRET'))).toBe(CLIENT_SECRET);
  step('Google allowed it: the code was traded with the verifier and the grant was stored');

  // The secret, the code and the tokens are in no answer, nothing on the page and no log line.
  const everywhere = [...seen, await page.content(), phone.h.logged()].join('\n');
  for (const value of [CLIENT_SECRET, CODE, REFRESH, ACCESS]) expect(everywhere).not.toContain(value);
  await page.context().close();
});
