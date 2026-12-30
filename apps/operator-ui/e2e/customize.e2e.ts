// Customize it (PANT-3532), in a signed-in browser against the real service: from Home to the page, a second speech
// provider gets its key there, a voice is heard with one press, a persona and a character are picked, the talk on
// the same page speaks in the chosen voice before anything is saved, one approval saves it all, the Talk page uses
// it afterwards, and a copy is put on the role, then weekly turns started, on the Assistants page, where Customize's one line
// about who answers leads (PANT-3614). Google's and OpenAI's speech services are stand-ins
// that write down what they were asked; the providers, voices and personas are the real lists of this build.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:service -w @cardea/operator-ui
//   CARDEA_UI_E2E_SHOTS=<folder> also leaves screenshots, light and dark, at 1440 and 390 px.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import * as googleStream from '../../receptionist/src/adapters/tts/google-stream.js';
import type { StreamingStt } from '../../receptionist/src/contracts/meeting.js';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { MODEL_KEY, SLUG, SPEECH_KEY } from '../../receptionist/test/support/fake-providers.js';
import { type LivePhone, livePhone } from '../../receptionist/test/support/live-phone.js';
import { sayWhy } from './say-why';

const GOOGLE_KEY = 'google-test-key-not-real';
const OPENAI_KEY = ['sk', 'test-key-not-real-0000000000000000000000'].join('-');
const shots = process.env.CARDEA_UI_E2E_SHOTS;
const step = (text: string) => process.stdout.write(`  - ${text}\n`);

/** What each stand-in was asked to say. */
const said: { provider: 'google' | 'openai'; voice: string; text: string; style: string }[] = [];

/** A quarter of a second of a quiet tone, as WAV at 24 kHz. */
function wav(): Buffer {
  const samples = 6000;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(24_000, 24);
  buffer.writeUInt32LE(48_000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1)
    buffer.writeInt16LE(Math.round(2000 * Math.sin((2 * Math.PI * 330 * i) / 24_000)), 44 + i * 2);
  return buffer;
}

/** Ten silent MPEG frames, for a provider asked for MP3. */
const mp3 = Buffer.concat(
  Array.from({ length: 10 }, () => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(413)])),
);

const realFetch = globalThis.fetch;
const speechServices: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname === 'api.openai.com') {
    if (!url.pathname.endsWith('/audio/speech')) return Response.json({ object: 'list', data: [] });
    const asked = JSON.parse(String(init?.body)) as Record<string, string | undefined>;
    said.push({
      provider: 'openai',
      voice: asked.voice ?? '',
      text: asked.input ?? '',
      style: asked.instructions ?? '',
    });
    const plain = asked.response_format === 'wav';
    return new Response(new Uint8Array(plain ? wav() : mp3), {
      headers: { 'content-type': plain ? 'audio/wav' : 'audio/mpeg' },
    });
  }
  if (url.hostname === 'generativelanguage.googleapis.com') {
    const body = String(init?.body);
    said.push({ provider: 'google', voice: /"voiceName":"([^"]+)"/.exec(body)?.[1] ?? '', text: body, style: body });
    const data = wav().subarray(44).toString('base64');
    return Response.json({
      candidates: [
        {
          content: { role: 'model', parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data } }] },
          finishReason: 'STOP',
        },
      ],
    });
  }
  return realFetch(input, init);
};

let browser: Browser;
let phone: LivePhone;
beforeAll(async () => {
  vi.stubGlobal('fetch', speechServices);
  vi.spyOn(googleStream, 'googleSpeechSamples').mockImplementation(async function* (opts) {
    said.push({ provider: 'google', voice: opts.voice, text: '', style: '' });
    yield Buffer.alloc(4800, 1);
  });
  browser = await chromium.launch({
    args: [
      '--disable-gpu',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=user-gesture-required',
    ],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  const listening = (): StreamingStt => () => ({ push: () => {}, close: () => {} });
  const slot = SLUG.toUpperCase().replaceAll('-', '_H');
  phone = await livePhone({
    talkGoogle: { listening },
    keyCheckFetch: speechServices,
    // Like a new install of the first five minutes: one Google key, and none for OpenAI.
    afterInit: async (h) => {
      const file = join(h.home, 'secrets.env');
      const kept = readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => !line.includes(SPEECH_KEY) && !line.includes(MODEL_KEY))
        .join('\n');
      writeFileSync(
        file,
        `${kept}\nCARDEA_SECRET__${slot}__STT_PGOOGLE__API_KEY=${GOOGLE_KEY}\nCARDEA_SECRET__${slot}__TTS_PGOOGLE__API_KEY=${GOOGLE_KEY}\n`,
      );
    },
  });
});
afterAll(async () => {
  const last = browser?.contexts().at(-1)?.pages().at(-1);
  if (shots && last) await last.screenshot({ path: join(shots, 'zz-where-it-ended.png'), fullPage: true });
  await browser?.close();
  await phone?.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function signIn(): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  sayWhy(page);
  page.setDefaultTimeout(30_000);
  page.on('pageerror', (error) => process.stdout.write(`    page error: ${error.message}\n`));
  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/`);
  await page.getByLabel('Pairing code').fill(await pairingCode(phone.h.home));
  await page.getByRole('button', { name: 'Sign in' }).click();
  // A page opened before the sign-in is through would be the sign-in again.
  await page.getByRole('heading', { level: 1, name: 'Sign in' }).waitFor({ state: 'detached' });
  return page;
}

/** Light and dark, wide and phone; the page is left as it was. Nothing may scroll sideways. */
async function shoot(page: Page, name: string, at?: string) {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.waitForTimeout(300);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (wide > 0)
      process.stdout.write(
        `    wider than the screen: ${await page.evaluate(() =>
          [...document.querySelectorAll('body *')]
            .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
            .slice(0, 12)
            .map((el) => `${el.tagName}.${el.className}`)
            .join(' | '),
        )}\n`,
      );
    expect(wide, `${name} at ${width} px scrolls sideways`).toBeLessThanOrEqual(0);
    if (!shots) continue;
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      if (at)
        await page
          .locator(at)
          .first()
          .evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(shots, `${name}-${width}-${colorScheme}.png`) });
      if (!at) await page.screenshot({ path: join(shots, `${name}-${width}-${colorScheme}-full.png`), fullPage: true });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1280, height: 900 });
}

it('change provider and voice, hear it, pick a persona, and talk in the chosen voice', async () => {
  const page = await signIn();

  // Home: optional, right after "Talk to it", opening on the spot.
  const entry = page.locator('.customize-it');
  await entry.waitFor();
  await entry.getByRole('button', { name: 'Customize' }).click();
  await shoot(page, 'home');
  await entry.getByRole('link', { name: /^Voice/ }).click();
  await page.getByRole('heading', { name: /^Customize / }).waitFor();
  await page.getByRole('radio', { name: /Google/ }).check();
  await page.getByRole('button', { name: 'Play Kore' }).waitFor();
  step('Home leads to the voice part of the page');

  // Filter by a word the provider uses, and hear a voice with one press.
  await page.getByRole('button', { name: 'warm', exact: true }).or(page.getByLabel('Find a voice')).first().waitFor();
  await page.getByLabel('Find a voice').fill('warm');
  await expect.poll(() => page.locator('.custom-voices li').count()).toBe(1);
  await page.getByLabel('Find a voice').fill('');
  await page.getByRole('button', { name: 'Play Puck' }).click();
  await expect.poll(() => said.at(-1)?.voice).toBe('Puck');
  const before = said.length;
  await page.getByRole('button', { name: 'Play Puck' }).waitFor();
  await page.getByRole('button', { name: 'Play Puck' }).click();
  await page.getByRole('button', { name: 'Play Puck' }).waitFor();
  expect(said.length, 'a repeat is not made again').toBe(before);
  step('a voice is heard with one press, and again without a new request');
  await shoot(page, 'voice');

  // The other provider needs a key: it says so and takes it here.
  await page.getByRole('radio', { name: /^OpenAI speech/ }).check();
  await page.getByRole('radio', { name: /^OpenAI speech.*Needs a key/ }).waitFor();
  await shoot(page, 'voice-key', '#voice');
  await page.locator('.custom-key input[type=password]').fill(OPENAI_KEY);
  await page.locator('.custom-key button[type=submit]').click();
  await expect.poll(() => page.locator('.custom-key').count(), { timeout: 30_000 }).toBe(0);
  await page.getByRole('button', { name: 'Play nova' }).click();
  await expect.poll(() => said.at(-1)).toMatchObject({ provider: 'openai', voice: 'nova' });
  await page.getByRole('radio', { name: 'nova' }).check();
  step('the second provider took its key on the page, and its voice was heard and chosen');

  // A persona, the name it suggests, and the character that comes with Cardea.
  await page.getByRole('button', { name: /^Show all \d+ manners/ }).click();
  await page.getByRole('button', { name: 'Play Dry wit' }).click();
  await expect.poll(() => said.at(-1)?.text).toContain('actually picks up the phone');
  expect(await page.getByText('did not answer with audio').count()).toBe(0);
  await page.getByRole('button', { name: 'Use Dry wit' }).click();
  await page.getByRole('button', { name: 'Call it Felix' }).click();
  await shoot(page, 'persona', '#persona');
  await page
    .getByRole('button', { name: /The doorway/ })
    .or(page.getByRole('radio', { name: /Comes with Cardea/ }))
    .first()
    .click();
  await page.getByRole('button', { name: 'Bring it in' }).click();
  await expect.poll(() => page.locator('.custom-face img').count()).toBe(1);
  await shoot(page, 'character', '#character');
  step('persona, name and character are picked; nothing is saved');

  // Talk on the same page: the unsaved voice, name and speaking style.
  said.length = 0;
  await page.getByRole('button', { name: 'Call Felix' }).click();
  await expect.poll(() => said.length, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(said[0]).toMatchObject({ provider: 'openai', voice: 'nova' });
  expect(said[0]?.style).toContain('deadpan');
  await shoot(page, 'talking');
  await page.getByRole('button', { name: 'End', exact: true }).click();
  step('the talk spoke in the chosen voice before anything was saved');

  // One approval for the page, decided on the page.
  const stored = async () => {
    const list = await phone.api('assistants.list', {});
    return { data: list.body.data.assistants, text: JSON.stringify(list.body.untrusted) };
  };
  expect((await stored()).text).not.toContain('Felix');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Approve: Felix' }).waitFor();
  expect((await stored()).text).not.toContain('Felix');
  // The question is on the screen, on a phone too.
  await expect
    .poll(() =>
      page.locator('.custom-save').evaluate((el) => el.getBoundingClientRect().top < window.innerHeight - 150),
    )
    .toBe(true);
  await shoot(page, 'save', '.custom-save');
  await page.getByRole('button', { name: 'Approve: Felix' }).click();
  await page.getByText('Saved. It answers like this from the next call.').waitFor();
  expect((await stored()).text).toContain('nova');
  step('one approval on the page saved everything');

  // Its greetings (PANT-3657): two lines written here, one switched off, one approval of their own, and the
  // save above did not need to know them.
  await page.getByRole('navigation', { name: 'On this page' }).getByRole('link', { name: 'Greetings' }).click();
  const greetings = page.locator('#greetings');
  const own = (kind: string) => greetings.getByRole('textbox', { name: `Your own line, ${kind}` });
  await own('hello').fill('Hi, Felix here.');
  await greetings.getByRole('button', { name: 'Add your own line, hello' }).click();
  await own('hello').fill('Hey, it is {name} at {answers_for}, on what must be the longest hello of the whole week.');
  await greetings.getByRole('button', { name: 'Add your own line, hello' }).click();
  await own('asks who is calling').fill('Who is this?');
  await greetings.getByRole('button', { name: 'Add your own line, asks who is calling' }).click();
  await greetings.getByRole('checkbox', { name: 'Hi, Felix here.' }).uncheck();
  await shoot(page, 'greetings', '#greetings');
  await greetings.getByRole('button', { name: 'Save the greetings' }).click();
  await greetings.getByRole('button', { name: 'Approve: greetings' }).waitFor();
  await shoot(page, 'greetings-ask', '#greetings .greeting-kind:last-of-type');
  const kept = async () => (await phone.api('assistants.greetings.show', { assistant: SLUG })).body;
  expect((await kept()).data.lines).toEqual([]);
  await greetings.getByRole('button', { name: 'Approve: greetings' }).click();
  await greetings.getByText('Saved. The next call or meeting hears one of these.').waitFor();
  expect((await kept()).data.lines).toMatchObject([
    { kind: 'hello', on: false },
    { kind: 'hello', on: true },
    { kind: 'asks_who', on: true },
  ]);
  expect(JSON.stringify((await kept()).untrusted)).toContain('Hi, {name} here.');
  step('its greetings were written, switched and saved with one approval of their own');

  // The Talk page now answers in it.
  said.length = 0;
  await page.getByRole('link', { name: 'Talk', exact: true }).click();
  await page.getByRole('button', { name: 'Call Felix' }).click();
  await expect.poll(() => said.length, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(said[0]).toMatchObject({ provider: 'openai', voice: 'nova' });
  await page.getByRole('button', { name: 'End', exact: true }).click();
  step('the Talk page speaks in the saved voice');

  const job = async () =>
    ((await phone.api('roles.show', {})).body.data?.roles as Record<string, unknown>[] | undefined)?.find(
      (one) => one.role === SLUG,
    );

  // A copy with another voice; Customize only says who answers and leads to the Assistants page (PANT-3614).
  await page.goBack();
  await page.getByRole('button', { name: 'Make a copy with another voice' }).click();
  await page.getByLabel('Name callers hear').fill('Ada');
  await page.getByRole('radio', { name: 'coral' }).check();
  await page.getByRole('button', { name: 'Save the copy' }).click();
  await page.getByRole('button', { name: 'Approve: Ada' }).click();
  await page.getByRole('heading', { name: 'Customize Ada' }).waitFor();
  const who = page.locator('#who');
  expect(await who.getByRole('radio').count()).toBe(0);
  expect(await who.getByRole('checkbox').count()).toBe(0);
  await shoot(page, 'who', '#who');
  await who.getByRole('link', { name: 'Change who answers under Assistants' }).click();
  await expect.poll(() => new URL(page.url()).search).toBe(`?role=${SLUG}`);

  // The Assistants page puts the copy on the role.
  const form = page.getByRole('form', { name: /^Assistants for / });
  await form.getByRole('checkbox', { name: 'Ada', exact: true }).check();
  await form.locator('.row.wrap', { hasText: 'Ada' }).getByRole('radio', { name: 'The usual one' }).check();
  await form.getByRole('button', { name: 'Send for approval' }).click();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect
    .poll(async () => (await job())?.default_assistant, {
      timeout: 30_000,
      interval: 2000,
    })
    .toBe('ada');
  step('a copy was made and put on the role on the Assistants page');

  // Turns by the week, on the Assistants page too.
  await form.getByRole('radio', { name: /^Take turns/ }).check();
  await form.getByRole('button', { name: 'Send for approval' }).click();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect
    .poll(async () => (await job())?.mix, { timeout: 30_000, interval: 2000 })
    .toMatchObject({ turn: 'week', keep_per_contact: false });
  await form.locator('[data-turns]').waitFor();
  await shoot(page, 'roles-turns', 'form');
  step('two assistants take turns, a week each');

  expect(phone.h.logged()).not.toContain(OPENAI_KEY);
  await page.context().close();
});
