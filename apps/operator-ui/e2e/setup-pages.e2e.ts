// The setup pages as a person meets them today (PANT-3715), for the persona run of findings f14 (fear of charges
// when choosing a number) and f114 (no voice test): start, company (the demo company), receptionist, Talk (made,
// approved and a voice call with a fake microphone), Connect, then the phone page with Plivo's fake shop up to the
// "Buy ...?" confirmation. Buy is never pressed, and the test fails if the shop sold anything.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npx vitest run --config e2e/vitest.config.ts e2e/setup-pages.e2e.ts
//   CARDEA_UI_E2E_SHOTS=<folder> leaves a desktop picture and the page's text of every step there.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LlmAdapter, LlmRequest, LlmResponse } from '@cardea/conversation';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { TalkLeg } from '../../receptionist/src/adapters/voice-runtime/livekit/phone.js';
import { prepareInstance } from '../../receptionist/src/core/init.js';
import { saveInstallModel } from '../../receptionist/src/settings/install-model.js';
import { plivoShop, shelf } from '../../receptionist/test/support/fake-plivo-shop.js';
import { type FakeInstall, fakeInstall } from '../../receptionist/test/support/fake-providers.js';
import { NOTHING_BOUGHT } from '../src/screens/ChooseNumber';
import { TRY_DEMO } from '../src/setup/first/CompanyPlace';
import { TALK_AGAIN } from '../src/setup/first/ConnectPlace';
import { FIRST_TITLE } from '../src/setup/first/FirstFive';

/** Invented, and put together here so that the repository scan finds none. */
const MODEL_KEY = ['SENTINEL', 'MODEL', 'KEY', '0000000000000000'].join('-');
const PLIVO_KEYS = ['MAEXAMPLEEXAMPLEEXAM', ['example', 'token'].join('-'), ['example', 'speech', 'key'].join('-')];

/** The install's model: a plain answer to anything, so no step waits on a real one. */
const model: LlmAdapter = {
  id: 'llm.openai',
  async generate<T>(_request: LlmRequest<T>): Promise<LlmResponse<T>> {
    return { value: 'Got it.' as T, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'fake' };
  },
};

/** The new receptionist's voice, with no LiveKit: it hears the microphone and ends when asked to. */
const voice = { heard: 0, ended: false };
const leg = (): TalkLeg => ({
  session: Promise.resolve('local-voice-e2e'),
  ended: new Promise<void>(() => {}),
  cancel: () => {
    voice.ended = true;
  },
  async join(_agent, signal) {
    signal.addEventListener('abort', () => {
      voice.ended = true;
    });
    return async () => {
      voice.heard += 1;
    };
  },
});
/** The receptionist the setup makes for the demo company; the service reads who may be called once, at start. */
const MADE = 'cogwheel-cycle-repair';

let browser: Browser;
let h: FakeInstall;
let operatorUrl: string;
const shots = process.env.CARDEA_UI_E2E_SHOTS;
let pictures = 0;
/** A desktop picture of the whole page and the text a person reads on it. */
async function picture(page: Page, name: string): Promise<void> {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  pictures += 1;
  await page.waitForTimeout(400);
  const file = `${String(pictures).padStart(2, '0')}-${name}`;
  await page.screenshot({ path: join(shots, `${file}.png`), fullPage: true });
  const text = await page.locator('main').first().innerText();
  writeFileSync(join(shots, `${file}.txt`), `${text.trim()}\n`);
}
const step = (text: string) => process.stdout.write(`  - ${text}\n`);

beforeAll(async () => {
  browser = await chromium.launch({
    args: ['--disable-gpu', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  h = fakeInstall({
    publicListener: false,
    keyCheckFetch: async () => Response.json({}),
    talkVoice: { ready: [MADE], leg },
  });
  const prepared = await prepareInstance(h.home);
  if (!prepared.ok) throw new Error(prepared.reason);
  await saveInstallModel(
    h.home,
    { adapter: 'llm.openai', settings: { model: 'gpt-5.4-mini' } },
    new Map([['API_KEY', MODEL_KEY]]),
  );
  h.script(model);
  const started = await h.run(['start']);
  if (started.err !== '') throw new Error(started.err);
  const service = h.started[0];
  if (service === undefined) throw new Error('the service did not start');
  operatorUrl = service.operatorUrl;
});
afterAll(async () => {
  await browser?.close();
  await h?.close();
  vi.unstubAllGlobals();
});

it('walks the setup pages from the start to the last page before a number is bought, and buys nothing', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(`${new URL(operatorUrl).origin}/ui/`);

  // Start and company: the demo company is read with one press.
  await page.getByRole('heading', { name: FIRST_TITLE }).waitFor();
  await picture(page, 'start');
  await page.getByRole('button', { name: TRY_DEMO }).click();
  const next = page.getByRole('link', { name: 'Next: your receptionist' });
  await next.waitFor();
  await picture(page, 'company');
  step('the demo company was read');

  // The receptionist: drafted with its default name.
  await next.click();
  const toTalk = page.getByRole('link', { name: /^Next: talk to / });
  await toTalk.waitFor();
  await picture(page, 'receptionist');
  step('the receptionist was drafted');

  // Talk: made and approved here, then called by voice.
  await toTalk.click();
  const make = page.getByRole('button', { name: /^Make .* and talk$/ });
  await make.waitFor();
  await picture(page, 'talk-before');
  await make.click();
  const call = page.getByRole('button', { name: /^Call / });
  const approve = page.getByRole('button', { name: /^Approve/ });
  // Making it asks for approvals on the page (D110): each is approved here, one after the other.
  await approve.first().waitFor();
  await picture(page, 'talk-approvals');
  for (let turn = 0; turn < 10 && (await approve.count()) > 0; turn += 1) {
    await approve.first().click();
    await page.waitForTimeout(800);
  }
  expect(await approve.count()).toBe(0);
  const slug = await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      let value: { slug?: string } | null = null;
      try {
        value = JSON.parse(localStorage.getItem(key) ?? 'null') as { slug?: string } | null;
      } catch {
        continue;
      }
      if (value && typeof value === 'object' && typeof value.slug === 'string' && value.slug) return value.slug;
    }
    return '';
  });
  expect(slug).toBe(MADE);
  await call.waitFor();
  await picture(page, 'talk-made');
  await call.click();
  await page.getByRole('button', { name: 'End', exact: true }).waitFor();
  await expect.poll(() => voice.heard, { timeout: 10_000 }).toBeGreaterThan(5);
  await picture(page, 'talk-calling');
  await page.getByRole('button', { name: 'End', exact: true }).click();
  await expect.poll(() => voice.ended).toBe(true);
  step(`made ${slug}, approved it here and talked to it by voice`);

  // Connect: the first offer is the number, with the way back to the voice talk.
  await page.getByRole('link', { name: 'Next: connect it' }).click();
  await page.getByRole('heading', { name: 'A phone number' }).waitFor();
  expect(await page.getByRole('link', { name: TALK_AGAIN }).count()).toBe(1);
  await picture(page, 'connect');
  step('Connect offers the number and the way back to the talk');

  // The phone page: Plivo's shop stands behind the service's fetch from here on.
  const shop = plivoShop([...shelf('217', 'SPRINGFIELD', 6), ...shelf('309', 'PEORIA', 2)]);
  await page.getByRole('link', { name: 'Get a phone number' }).click();
  await page.getByRole('heading', { name: '1. Your phone company' }).waitFor();
  await picture(page, 'phone-company');
  await page.getByRole('radio', { name: /Plivo/ }).check();
  // Only the phone company's own form: "Your own phone" below it has a number box of its own.
  const carrier = page.locator('form.model-key', {
    has: page.getByRole('button', { name: 'Connect', exact: true }),
  });
  const boxes = carrier.locator('input:not([type="hidden"])');
  await boxes.first().waitFor();
  const count = await boxes.count();
  for (let i = 0; i < count; i += 1) await boxes.nth(i).fill(PLIVO_KEYS[i] ?? PLIVO_KEYS[0] ?? '');
  await picture(page, 'phone-company-keys');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const offers = page.getByRole('list', { name: 'Numbers you can buy' });
  await offers.waitFor();
  expect(await page.locator('main').first().innerText()).toContain(NOTHING_BOUGHT);
  await picture(page, 'phone-numbers');
  step('Plivo connected, and the numbers are shown with their prices');

  await offers
    .getByRole('button', { name: /^Choose / })
    .first()
    .click();
  const buy = page.getByRole('region', { name: 'Confirm the purchase' });
  await buy.waitFor();
  expect(await buy.innerText()).toContain(NOTHING_BOUGHT);
  await picture(page, 'phone-buy-confirm');
  step('the last page before anything is bought; Buy is not pressed');

  expect(shop.bought).toEqual([]);
  await context.close();
});
