// The Background sound part of Customize (PANT-4293), in a signed-in browser against the real service: a sound is
// heard under the voice in phone quality, the voice service is asked only after the question, the sound stops on a
// second press and on leaving the page, a sound of one's own is added, heard, chosen and deleted, and saving
// changes the setting. Google's speech service is a stand-in that counts what it was asked. The browser is muted.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:service -w @cardea/operator-ui
//   CARDEA_UI_E2E_SHOTS=<folder> also leaves screenshots, light and dark, at 1440 and 390 px.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { MODEL_KEY, SLUG, SPEECH_KEY } from '../../receptionist/test/support/fake-providers.js';
import { type LivePhone, livePhone } from '../../receptionist/test/support/live-phone.js';

const GOOGLE_KEY = 'google-test-key-not-real';
const shots = process.env.CARDEA_UI_E2E_SHOTS;
const step = (text: string) => process.stdout.write(`  - ${text}\n`);

/** How often the voice service was asked. */
let spent = 0;

/** Two seconds of a quiet tone at 24 kHz, as Google gives it. */
const tone = Buffer.alloc(96_000);
for (let i = 0; i < 48_000; i++)
  tone.writeInt16LE(Math.round(2000 * Math.sin((2 * Math.PI * 330 * i) / 24_000)), i * 2);

/** Twelve seconds of faint noise as a 16-bit WAV file: the operator's room. */
function room(): Buffer {
  const rate = 16_000;
  const samples = rate * 12;
  const file = Buffer.alloc(44 + samples * 2);
  file.write('RIFF', 0);
  file.writeUInt32LE(36 + samples * 2, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(rate * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write('data', 36);
  file.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) file.writeInt16LE(Math.round(400 * Math.sin(i * i * 0.37)), 44 + i * 2);
  return file;
}

const realFetch = globalThis.fetch;
const speechService: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== 'generativelanguage.googleapis.com') return realFetch(input, init);
  spent += 1;
  const inlineData = { mimeType: 'audio/L16;codec=pcm;rate=24000', data: tone.toString('base64') };
  return Response.json({ candidates: [{ content: { role: 'model', parts: [{ inlineData }] }, finishReason: 'STOP' }] });
};

let browser: Browser;
let phone: LivePhone;
beforeAll(async () => {
  vi.stubGlobal('fetch', speechService);
  browser = await chromium.launch({
    args: ['--disable-gpu', '--mute-audio', '--autoplay-policy=user-gesture-required'],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  const slot = SLUG.toUpperCase().replaceAll('-', '_H');
  phone = await livePhone({
    keyCheckFetch: speechService,
    // Like a new install: one Google key.
    afterInit: async (h) => {
      const file = join(h.home, 'secrets.env');
      const kept = readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => !line.includes(SPEECH_KEY) && !line.includes(MODEL_KEY))
        .join('\n');
      writeFileSync(file, `${kept}\nCARDEA_SECRET__${slot}__TTS_PGOOGLE__API_KEY=${GOOGLE_KEY}\n`);
    },
  });
});
afterAll(async () => {
  const last = browser?.contexts().at(-1)?.pages().at(-1);
  if (shots && last) await last.screenshot({ path: join(shots, 'zz-where-it-ended.png'), fullPage: true });
  await browser?.close();
  await phone?.close();
  vi.unstubAllGlobals();
});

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

it('hear a sound under the voice, add one, choose it, and delete it', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (error) => process.stdout.write(`    page error: ${error.message}\n`));
  // Counts what sounds, so silence can be proved in a muted browser.
  await page.addInitScript(() => {
    const all = new Set<HTMLMediaElement>();
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      all.add(this);
      return play.call(this);
    };
    Object.assign(window, { sounding: () => [...all].filter((one) => !one.paused && one.duration > 2).length });
  });
  const sounding = () => page.evaluate(() => (window as unknown as { sounding(): number }).sounding());
  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/`);
  await page.getByLabel('Pairing code').fill(await pairingCode(phone.h.home));
  await page.getByRole('button', { name: 'Sign in' }).click();
  const entry = page.locator('.customize-it');
  await entry.getByRole('button', { name: 'Customize' }).click();
  await entry.getByRole('link', { name: /^Voice/ }).click();
  await page.getByRole('radio', { name: /Google/ }).check();
  await page.getByRole('button', { name: 'Play Kore' }).waitFor();
  await page.getByRole('radio', { name: 'Kore' }).check();
  await page.getByRole('navigation', { name: 'On this page' }).getByRole('link', { name: 'Background sound' }).click();
  const part = page.locator('#sound');
  const state = part.locator('.sound-state');
  await part.getByRole('button', { name: 'Play Soft fan' }).waitFor();
  expect(await sounding()).toBe(0);
  await shoot(page, 'sound', '#sound');

  // No sample of the voice: the question first, and the free answer spends nothing.
  await part.getByRole('button', { name: 'Play Soft fan' }).click();
  await part.getByText('There is no sample of this voice yet.').waitFor();
  expect(spent).toBe(0);
  await shoot(page, 'sound-asks', '#sound');
  await page.keyboard.press('Enter');
  await expect.poll(() => state.textContent()).toContain('Playing: Soft fan, by itself');
  expect(await sounding()).toBe(1);
  expect(spent).toBe(0);
  await part.getByRole('button', { name: 'Stop Soft fan' }).click();
  expect(await sounding()).toBe(0);
  step('without a sample it asks first; the sound alone costs nothing');

  await part.getByRole('button', { name: 'Play Soft coffee shop' }).click();
  await part.getByRole('button', { name: 'Make the sample and play' }).click();
  await expect.poll(() => state.textContent()).toContain('Playing: Soft coffee shop, with the voice');
  expect(spent).toBe(1);
  await shoot(page, 'sound-playing', '#sound');
  await part.getByRole('button', { name: /^(Play|Stop) Soft coffee shop/ }).waitFor();
  if ((await state.getAttribute('data-state')) === 'playing')
    await part.getByRole('button', { name: 'Stop Soft coffee shop' }).click();
  await part.getByRole('button', { name: 'Play Soft office' }).click();
  await expect.poll(() => state.textContent()).toContain('Playing: Soft office, with the voice');
  await part.getByRole('slider').focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => state.textContent()).toContain('Playing: Soft office, with the voice');
  expect(spent, 'one sample is made once').toBe(1);
  step('the sample is made once and used for every sound and level');

  // A sound of one's own.
  await part.getByText('Add a sound of your own').click();
  await part
    .getByLabel('A sound file')
    .setInputFiles({ name: 'talk.wav', mimeType: 'audio/wav', buffer: Buffer.from('no') });
  await part.getByText('This browser cannot read that file as sound.').waitFor();
  await part.getByLabel('A sound file').setInputFiles({ name: 'Kitchen.wav', mimeType: 'audio/wav', buffer: room() });
  await part.getByText('0:12 ready.').waitFor();
  await shoot(page, 'sound-own', '#sound .own-sound');
  await part.getByRole('button', { name: 'Keep it' }).click();
  await part.getByRole('button', { name: 'Play Kitchen' }).waitFor();
  const kept = join(phone.h.home, 'room-sound', 'own', 'kitchen.wav');
  expect(existsSync(kept)).toBe(true);
  // It is on the machine, and no page of the public listener has it.
  expect((await realFetch(new URL('/room-sound/own/kitchen.wav', phone.publicUrl))).status).toBe(404);
  await part.getByRole('button', { name: 'Play Kitchen' }).click();
  await expect.poll(() => state.textContent()).toContain('Playing: Kitchen');
  await part.getByRole('radio', { name: /^Kitchen/ }).check();
  await shoot(page, 'sound-list', '#sound fieldset');
  await part.getByRole('button', { name: 'Use this sound' }).click();
  await part.getByText('Saved. The next call has it.').waitFor();
  expect((await phone.api('room_sound.show', { slug: SLUG })).body.data).toMatchObject({
    choice: 'own',
    own: 'kitchen.wav',
    level_dbfs: -45,
  });
  step('an own sound is added, heard, chosen and saved');

  // Leaving the page ends the sound.
  if ((await state.getAttribute('data-state')) !== 'playing')
    await part.getByRole('button', { name: 'Play Soft fan' }).click();
  await expect.poll(sounding).toBe(1);
  await page.getByRole('link', { name: 'Talk', exact: true }).click();
  await part.waitFor({ state: 'detached' });
  expect(await sounding()).toBe(0);
  await page.goBack();
  await part.getByRole('button', { name: 'Delete Kitchen' }).click();
  await shoot(page, 'sound-delete', '#sound fieldset');
  await part.getByRole('button', { name: 'Confirm' }).click();
  await part.getByText('It is set to a sound of your own that is not here any more.').waitFor();
  expect(existsSync(kept)).toBe(false);
  await shoot(page, 'sound-gone', '#sound');
  step('leaving the page ends the sound, and a deleted sound is gone from the disk');
  expect(spent).toBe(1);
  await context.close();
});
