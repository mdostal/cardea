// PANT-3309, revised by PANT-4924: on the meeting camera the state and the voice read on a small tile. With only
// still pictures the picture stays still and the quiet sign shows them. Rendered by a real Chromium on a fake
// meeting page served for meet.google.com (no Google page is loaded); frames are sampled at 320x180 from the track
// the page gets from `getUserMedia`, as Meet would show them on a tile.
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installVoice, type MeetCameraBoot } from '../../../src/adapters/channel/meet-browser/meet-page.js';
import { characterStateCues } from '../../../src/character/cues.js';
import { discPng } from '../../support/png.js';

const MEET_LINK = 'https://meet.google.com/abc-defg-hij';

/** A Chromium on this machine: named, Playwright's own, or the newest one in Playwright's cache. */
function findChromium(): string | undefined {
  const named = process.env.CARDEA_MEET_TEST_CHROMIUM || process.env.CARDEA_UI_E2E_CHROMIUM;
  if (named) return named;
  const own = chromium.executablePath();
  if (existsSync(own)) return own;
  const caches = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    join(homedir(), '.cache', 'ms-playwright'),
    join(homedir(), 'Library', 'Caches', 'ms-playwright'),
  ].filter((dir): dir is string => Boolean(dir) && existsSync(dir as string));
  for (const cache of caches) {
    const builds = readdirSync(cache)
      .filter((name) => /^chromium(?:_headless_shell)?-\d+$/.test(name))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const build of builds) {
      for (const file of [
        join(cache, build, 'chrome-linux64', 'chrome'),
        join(cache, build, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
        join(cache, build, 'chrome-linux', 'chrome'),
        join(cache, build, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
        join(cache, build, 'chrome-headless-shell-mac-x64', 'chrome-headless-shell'),
      ]) {
        if (existsSync(file)) return file;
      }
    }
  }
  return undefined;
}

const CHROMIUM = findChromium();

/** Raw 24 kHz 16-bit mono speech-like audio as the realtime voice streams it: a tone in syllables. */
function voicePcm(seconds: number): string {
  const rate = 24_000;
  const samples = Math.round(rate * seconds);
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const t = i / rate;
    const syllable = Math.max(0, Math.sin(t * 2 * Math.PI * 4));
    buf.writeInt16LE(Math.round(Math.sin(t * 2 * Math.PI * 220) * 20_000 * syllable), i * 2);
  }
  return buf.toString('base64');
}

const FAKE_MEETING = `<!doctype html><html><body>
<video id="tile" autoplay muted playsinline width="320" height="180"></video>
<script>
  const tile = document.getElementById('tile');
  window.fake = {
    async join() {
      tile.srcObject = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      await tile.play();
    },
    ready: () => tile.readyState >= 2 && tile.videoWidth > 0,
    sample() {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(tile, 0, 0, 320, 180);
      return ctx.getImageData(0, 0, 320, 180).data;
    },
  };
</script>
</body></html>`;

declare const window: {
  fake: { join(): Promise<void>; ready(): boolean; sample(): Uint8ClampedArray };
  cardeaVoice: { pcm(encoded: string): Promise<void>; stop(): void };
  cardeaCamera?: { setState(state: string): void };
};

const PIXELS = 320 * 180;

/** Pixels that differ outside the quiet sign, the lower-left 140x70 of the 320x180 tile. */
function changedOutsideSign(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let count = 0;
  for (let i = 0; i < a.length; i += 4) {
    const x = (i / 4) % 320;
    const y = Math.floor(i / 4 / 320);
    if (x < 140 && y >= 110) continue;
    const d =
      Math.abs((a[i] ?? 0) - (b[i] ?? 0)) +
      Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) +
      Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
    if (d > 60) count += 1;
  }
  return count;
}

/** How many pixels differ clearly between two 320x180 frames. */
function changed(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let count = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d =
      Math.abs((a[i] ?? 0) - (b[i] ?? 0)) +
      Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) +
      Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
    if (d > 60) count += 1;
  }
  return count;
}

async function until<T>(read: () => Promise<T> | T, ok: (value: T) => boolean, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await Promise.resolve()
      .then(read)
      .catch(() => undefined);
    if (value !== undefined && ok(value)) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The bundled default's shape: one picture, the states shown by the cues.
const CAMERA: MeetCameraBoot = {
  background: '#202733',
  states: { idle: `data:image/png;base64,${discPng(256, [90, 110, 200]).toString('base64')}` },
  cues: characterStateCues(),
  displayName: 'Marlow · Front desk',
};

describe.skipIf(CHROMIUM === undefined)('PANT-3309 / PANT-4924 a still portrait on the meeting camera', () => {
  let browser: Browser;
  const contexts: BrowserContext[] = [];
  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: CHROMIUM,
      headless: true,
      args: ['--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
    });
  });
  afterEach(async () => {
    for (const context of contexts.splice(0)) await context.close().catch(() => {});
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function meeting(): Promise<Page> {
    const context = await browser.newContext();
    contexts.push(context);
    await context.route('**/*', (route) =>
      route.request().url().startsWith(MEET_LINK)
        ? route.fulfill({ status: 200, contentType: 'text/html', body: FAKE_MEETING })
        : route.abort(),
    );
    const page = await context.newPage();
    await page.addInitScript(installVoice, CAMERA);
    await page.goto(MEET_LINK);
    await page.evaluate(() => window.fake.join());
    await until(
      () => page.evaluate(() => window.fake.ready()),
      (ready) => ready,
      'camera frames',
    );
    return page;
  }

  const sample = (page: Page) => page.evaluate(() => window.fake.sample());
  const setState = (page: Page, state: string) => page.evaluate((s) => window.cardeaCamera?.setState(s), state);

  /** The most a frame moves away from `base` over `count` samples, `every` ms apart. */
  async function most(page: Page, base: Uint8ClampedArray, count = 6, every = 120): Promise<number> {
    let top = 0;
    for (let i = 0; i < count; i++) {
      await pause(every);
      top = Math.max(top, changed(base, await sample(page)));
    }
    return top;
  }

  // PANT-4924: with only still pictures there is no face to move. A bouncing picture with a painted mouth (which
  // landed on the neck) and rings round it read as broken, so the picture stays as it is and the quiet sign in the
  // lower left shows the state and the voice.
  it('streamed realtime voice leaves a still portrait where it is: no bounce, no painted mouth, no rings', async () => {
    const page = await meeting();
    await setState(page, 'speaking');
    await pause(400);
    const silent = await sample(page);

    // The realtime voice arrives as streamed PCM chunks, not one clip.
    await page.evaluate(
      async (chunks) => {
        for (const chunk of chunks) await window.cardeaVoice.pcm(chunk);
      },
      [voicePcm(0.5), voicePcm(0.5), voicePcm(0.5), voicePcm(0.5)],
    );
    let away = 0;
    for (let i = 0; i < 8; i++) {
      await pause(120);
      const frame = await sample(page);
      expect(changedOutsideSign(silent, frame), 'only the sign moves with the voice').toBe(0);
      away = Math.max(away, changed(silent, frame));
    }
    expect(away, 'the picture itself does not move').toBeLessThan(PIXELS * 0.005);

    await page.evaluate(() => window.cardeaVoice.stop());
    await pause(1200);
    expect(changed(silent, await sample(page))).toBeLessThan(PIXELS * 0.002);
  }, 60_000);

  it('listening and thinking read apart in the quiet sign, with nothing pulsing round the picture', async () => {
    const page = await meeting();
    await setState(page, 'listening');
    await pause(400);
    const listening = await sample(page);
    expect(await most(page, listening), 'listening draws no ripples or breathing ring').toBe(0);

    await setState(page, 'thinking');
    await pause(400);
    const thinking = await sample(page);
    expect(await most(page, thinking), 'thinking turns no arc').toBe(0);

    expect(changed(listening, thinking), 'the sign says which').toBeGreaterThan(10);
    expect(changedOutsideSign(listening, thinking), 'and nothing else changes').toBe(0);
  }, 60_000);
});
