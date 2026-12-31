// PANT-4773: a face drawn live from a picture, on the Meet camera of a real Chromium. The joiner's own page
// scripts run on a fake meeting page, as in live-face-camera.test.ts; the face is the drawn one from
// `test/support/picture-face.ts`. Software WebGL, no sound, no Google page.
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installVoice, type MeetCameraBoot } from '../../../src/adapters/channel/meet-browser/meet-page.js';
import type { FrameBudgetStats } from '../../../src/character/live-face/driver.js';
import {
  LIVE_FACE_COOLDOWN_MS,
  LIVE_FACE_MAX_FALLBACKS,
  liveFaceKitScript,
  type PictureFacePayload,
} from '../../../src/character/live-face/index.js';
import { readPictureFace } from '../../../src/character/live-face/picture-payload.js';
import { writeDrawnFace } from '../../support/picture-face.js';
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

/** A second of a loud tone: 24 kHz 16-bit mono WAV, base64. */
function toneWav(seconds = 1): string {
  const rate = 24_000;
  const samples = rate * seconds;
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++)
    buf.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * 220) * 20_000), 44 + i * 2);
  return buf.toString('base64');
}

// The page puts its camera on a tile, as Meet does, and samples it at 320x180.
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
      // Keep the typed array so Playwright transfers bytes instead of serializing 230,400 numbers.
      return ctx.getImageData(0, 0, 320, 180).data;
    },
  };
</script>
</body></html>`;

interface Fake {
  join(): Promise<void>;
  ready(): boolean;
  sample(): Uint8ClampedArray;
}
declare const window: {
  fake: Fake;
  cardeaVoice: { play(encoded: string): Promise<void> };
  said?: string[];
  slow?: boolean;
  cardeaFaceNews?: (news: string) => void;
  cardeaCamera?: {
    setState(state: string): void;
    loadFace(p: PictureFacePayload): boolean;
    liveFace(): FrameBudgetStats | undefined;
  };
};

/** How many pixels differ clearly between two frames, inside a box of the 320x180 sample. */
function changed(a: Uint8ClampedArray, b: Uint8ClampedArray, box = { x0: 0, y0: 0, x1: 320, y1: 180 }): number {
  let count = 0;
  for (let y = box.y0; y < box.y1; y++) {
    for (let x = box.x0; x < box.x1; x++) {
      const i = (y * 320 + x) * 4;
      const d =
        Math.abs((a[i] ?? 0) - (b[i] ?? 0)) +
        Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) +
        Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
      if (d > 60) count += 1;
    }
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

function payload(): PictureFacePayload {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-picture-camera-'));
  try {
    writeDrawnFace(dir);
    const read = readPictureFace(dir);
    if (!read.ok) throw new Error(read.reason);
    return read.payload;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

type Box = { x0: number; y0: number; x1: number; y1: number };
/** The average colour of a box of the 320x180 sample. */
function colour(frame: Uint8ClampedArray, box: Box): [number, number, number] {
  const sum: [number, number, number] = [0, 0, 0];
  for (let y = box.y0; y < box.y1; y++)
    for (let x = box.x0; x < box.x1; x++)
      for (const k of [0, 1, 2] as const) sum[k] += frame[(y * 320 + x) * 4 + k] ?? 0;
  const n = (box.x1 - box.x0) * (box.y1 - box.y0);
  return sum.map((v) => Math.round(v / n)) as [number, number, number];
}

describe.skipIf(CHROMIUM === undefined)('PANT-4773 a picture face on the Meet camera (real Chromium)', () => {
  let browser: Browser;
  const contexts: BrowserContext[] = [];
  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: CHROMIUM,
      headless: true,
      args: [
        '--mute-audio',
        '--disable-gpu',
        '--autoplay-policy=no-user-gesture-required',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
      ],
    });
  });
  afterEach(async () => {
    for (const context of contexts.splice(0)) await context.close().catch(() => {});
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function meeting(more: Partial<MeetCameraBoot> = {}): Promise<Page> {
    const context = await browser.newContext();
    contexts.push(context);
    await context.route('**/*', (route) =>
      route.request().url().startsWith(MEET_LINK)
        ? route.fulfill({ status: 200, contentType: 'text/html', body: FAKE_MEETING })
        : route.abort(),
    );
    const page = await context.newPage();
    await page.addInitScript({ content: liveFaceKitScript() });
    const boot: MeetCameraBoot = {
      background: '#202733',
      states: { idle: `data:image/png;base64,${discPng(256, [90, 110, 200]).toString('base64')}` },
      // Movement is looked at, also where software drawing misses the 15 frames.
      faceBudget: { budgetMs: 5_000, cooldownMs: LIVE_FACE_COOLDOWN_MS, maxFallbacks: LIVE_FACE_MAX_FALLBACKS },
      ...more,
    };
    await page.addInitScript(() => {
      window.said = [];
      window.cardeaFaceNews = (news) => window.said?.push(news);
    });
    await page.addInitScript(installVoice, boot);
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
  const stats = (page: Page) => page.evaluate(() => window.cardeaCamera?.liveFace());

  it('draws the picture with its parts in place, and opens the mouth with the voice', async () => {
    const page = await meeting();
    await pause(300);
    const still = await sample(page);
    expect(await page.evaluate((p) => window.cardeaCamera?.loadFace(p), payload())).toBe(true);
    await until(
      () => stats(page),
      (s) => (s?.frames ?? 0) >= 25,
      'picture face frames',
    );
    const quiet = await sample(page);
    expect(changed(still, quiet)).toBeGreaterThan(2_000);
    // Hair, forehead, shoulders, and the wall beside them: each its own colour, once the opening smile is over.
    const near = (box: Box, want: [number, number, number], far = 30) => {
      const got = colour(quiet, box);
      expect(Math.max(...got.map((v, k) => Math.abs(v - (want[k] ?? 0)))), `${got} is not ${want}`).toBeLessThan(far);
    };
    near({ x0: 150, y0: 36, x1: 170, y1: 44 }, [150, 60, 30]);
    near({ x0: 150, y0: 78, x1: 170, y1: 90 }, [220, 180, 150], 40);
    near({ x0: 150, y0: 145, x1: 170, y1: 165 }, [40, 90, 160]);
    const wall = colour(quiet, { x0: 5, y0: 60, x1: 25, y1: 80 });
    expect(Math.max(...wall)).toBeLessThan(110);

    // Under the lips it turns dark when the lower half comes down.
    const mouth = { x0: 150, y0: 107, x1: 170, y1: 116 };
    const shut = colour(quiet, mouth)[0];
    await page.evaluate(() => window.cardeaCamera?.setState('speaking'));
    const speaking = page.evaluate((tone) => window.cardeaVoice.play(tone), toneWav(2));
    let open = shut;
    for (let i = 0; i < 12; i++) {
      await pause(120);
      open = Math.min(open, colour(await sample(page), mouth)[0]);
    }
    await speaking;
    expect(open).toBeLessThan(shut - 40);
    await until(
      async () => colour(await sample(page), mouth)[0],
      (red) => red > shut - 25,
      'the closed mouth',
    );
  }, 60_000);

  it('keeps the still picture when a picture of the face cannot be read', async () => {
    const page = await meeting();
    await pause(300);
    const still = await sample(page);
    const broken = payload();
    const head = broken.textures.head;
    if (head) head.image = 'data:image/png;base64,AAAA';
    expect(await page.evaluate((p) => window.cardeaCamera?.loadFace(p), broken)).toBe(true);
    await pause(800);
    expect((await stats(page))?.frames).toBe(0);
    expect(changed(still, await sample(page))).toBeLessThan(5);
    expect(await page.evaluate(() => window.said)).toEqual(['pictures']);
  }, 60_000);

  it('stands the still picture where the live face stood, says why, and brings the face back', async () => {
    // Four green corners on a clear 16:9 picture: drawn edge to edge they reach the camera's own corners.
    const wide = await browser.newPage();
    const idle = (await wide.evaluate(`(() => {
      const c = document.createElement('canvas'); c.width = 640; c.height = 360;
      const x = c.getContext('2d'); x.fillStyle = 'rgb(0, 200, 0)';
      for (const [a, b] of [[0, 0], [600, 0], [0, 320], [600, 320]]) x.fillRect(a, b, 40, 40);
      return c.toDataURL('image/png');
    })()`)) as string;
    await wide.close();
    const page = await meeting({
      framed: true,
      displayName: 'Robin',
      states: { idle },
      faceBudget: { budgetMs: 1_000, cooldownMs: 1_500, maxFallbacks: LIVE_FACE_MAX_FALLBACKS },
    });
    await pause(400);
    const corners = [
      { x0: 2, y0: 2, x1: 14, y1: 14 },
      { x0: 306, y0: 2, x1: 318, y1: 14 },
      { x0: 306, y0: 166, x1: 318, y1: 178 },
    ];
    const standsStill = (frame: Uint8ClampedArray) => corners.every((box) => colour(frame, box)[1] > 150);
    const still = await sample(page);
    expect(standsStill(still)).toBe(true);
    // The rest of it is clear: the wall is seen through it, with no bar across the bottom.
    expect(colour(still, { x0: 150, y0: 160, x1: 170, y1: 178 })[1]).toBeLessThan(110);

    await page.evaluate(() => {
      // One drawing takes too long when the test asks for it.
      const kit = (window as unknown as { cardeaLiveFaceKit: { createPictureRenderer(...a: unknown[]): unknown } })
        .cardeaLiveFaceKit;
      const make = kit.createPictureRenderer;
      kit.createPictureRenderer = (...args) => {
        const made = make(...args) as { draw(pose: unknown): boolean };
        const draw = made.draw;
        made.draw = (pose) => {
          if (window.slow) for (const end = performance.now() + 1_100; performance.now() < end; );
          window.slow = false;
          return draw(pose);
        };
        return made;
      };
    });
    expect(await page.evaluate((p) => window.cardeaCamera?.loadFace(p), payload())).toBe(true);
    await until(
      () => sample(page),
      (frame) => !standsStill(frame),
      'the live face',
    );
    await page.evaluate(() => {
      window.slow = true;
    });
    await until(
      () => sample(page),
      (frame) => standsStill(frame),
      'the still picture',
    );
    expect(await page.evaluate(() => window.said)).toEqual(['slow']);
    await until(
      () => sample(page),
      (frame) => !standsStill(frame),
      'the live face again',
    );
    expect(await page.evaluate(() => window.said)).toEqual(['slow', 'live']);
    // A busy test machine may fail a trial out of sight first; how falls are counted is tested in live-face.test.ts.
    const after = await stats(page);
    expect(after?.onStills).toBe(false);
    expect(after?.fallbacks).toBeGreaterThanOrEqual(1);
  }, 60_000);
});
