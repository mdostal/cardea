// PANT-3430: the 2D face drawn from layers on the Meet camera, moved by the shared face driver, in a real
// Chromium.
//
// The test character is built here: a grey body and boxes for brows, eyes and mouth, each variant its own
// colour, so the camera's own canvas says which layer it drew. The joiner's page scripts (the live-face kit
// and the voice and camera script) run on a fake meeting page served here for meet.google.com: no Google
// page is ever loaded. The voice is sung vowels made from formants, played through the page's own player.
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installVoice, type MeetCameraBoot } from '../../../src/adapters/channel/meet-browser/meet-page.js';
import { liveFaceKitScript } from '../../../src/character/live-face/index.js';
import { boxPng, discPng } from '../../support/png.js';
import { findChromium } from './chromium.js';

const MEET_LINK = 'https://meet.google.com/abc-defg-hij';
const CHROMIUM = findChromium();

type Rgb = [number, number, number];
const uri = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`;
// Where each part sits on its layer, as fractions of the 256-pixel square.
const BROWS = { x0: 0.25, x1: 0.75, y0: 0.22, y1: 0.3 };
const EYES = { x0: 0.25, x1: 0.75, y0: 0.34, y1: 0.44 };
const MOUTH = { x0: 0.3, x1: 0.7, y0: 0.62, y1: 0.78 };
const BROW_COLOURS: Record<string, Rgb> = { neutral: [0, 200, 0], raised: [0, 0, 230], furrowed: [230, 0, 0] };
const EYE_COLOURS: Record<string, Rgb> = {
  open: [0, 200, 0],
  closed: [230, 0, 0],
  wide: [0, 0, 230],
  squint: [230, 230, 0],
};
const MOUTH_COLOURS: Record<string, Rgb> = {
  A: [255, 128, 0],
  B: [0, 200, 0],
  C: [0, 200, 200],
  D: [230, 0, 0],
  E: [0, 0, 230],
  F: [230, 0, 230],
  G: [230, 230, 0],
  H: [255, 255, 255],
  X: [110, 60, 20],
};
const layerSet = (box: typeof EYES, colours: Record<string, Rgb>) =>
  Object.fromEntries(Object.entries(colours).map(([k, rgb]) => [k, uri(boxPng(256, [{ ...box, rgb }]))]));

const CAMERA: MeetCameraBoot = {
  background: '#202733',
  states: { idle: uri(discPng(256, [90, 110, 200])) },
  layers: {
    body: uri(discPng(256, [120, 120, 120])),
    brows: layerSet(BROWS, BROW_COLOURS) as NonNullable<MeetCameraBoot['layers']>['brows'],
    eyes: layerSet(EYES, EYE_COLOURS) as NonNullable<MeetCameraBoot['layers']>['eyes'],
    mouth: layerSet(MOUTH, MOUTH_COLOURS),
  },
};

// The layers are drawn 540 pixels high in the middle of the 1280x720 camera.
const at = (box: typeof EYES) => ({ x: 640, y: Math.round(90 + ((box.y0 + box.y1) / 2) * 540) });
const POINTS = { brows: at(BROWS), eyes: at(EYES), mouth: at(MOUTH) };

function nearest(rgb: Rgb, colours: Record<string, Rgb>): string {
  let best = 'none';
  let bestDistance = 60 * 60 * 3;
  for (const [name, c] of Object.entries(colours)) {
    const d = (rgb[0] - c[0]) ** 2 + (rgb[1] - c[1]) ** 2 + (rgb[2] - c[2]) ** 2;
    if (d < bestDistance) {
      best = name;
      bestDistance = d;
    }
  }
  return best;
}

const SHAPES = ['aa', 'ih', 'ou', 'ee', 'oh'] as const;
const VOWELS: Record<(typeof SHAPES)[number], [number, number, number]> = {
  aa: [800, 1250, 2600],
  ih: [290, 2300, 3000],
  ou: [330, 800, 2400],
  ee: [480, 1900, 2600],
  oh: [500, 880, 2500],
};

/** A sung vowel at 24 kHz as a 16-bit mono WAV, base64: harmonics of 120 Hz shaped by three formants. */
function vowelWav(formants: [number, number, number], seconds: number): string {
  const rate = 24_000;
  const out = new Float32Array(Math.round(rate * seconds));
  const bandwidths = [80, 100, 140];
  const f0 = 120;
  for (let h = 1; h * f0 < 4500; h++) {
    const fh = h * f0;
    let gain = 1 / h;
    for (let k = 0; k < 3; k++) {
      const f = formants[k] ?? 0;
      gain /= Math.sqrt((fh * fh - f * f) ** 2 / f ** 4 + ((fh * (bandwidths[k] ?? 0)) / (f * f)) ** 2);
    }
    for (let i = 0; i < out.length; i++)
      out[i] = (out[i] ?? 0) + gain * Math.sin((2 * Math.PI * fh * i) / rate + h * 1.3);
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  const buf = Buffer.alloc(44 + out.length * 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + out.length * 2, 4);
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
  buf.writeUInt32LE(out.length * 2, 40);
  for (let i = 0; i < out.length; i++) buf.writeInt16LE(Math.round(((out[i] ?? 0) / peak) * 0.5 * 32767), 44 + i * 2);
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
  };
</script>
</body></html>`;

interface Sample {
  t: number;
  brows: Rgb;
  eyes: Rgb;
  mouth: Rgb;
}
declare const window: {
  fake: { join(): Promise<void>; ready(): boolean };
  cardeaVoice: { play(encoded: string): Promise<number>; stop(): void };
  cardeaCamera?: { setState(state: string): void; picture: unknown };
  watch?: { samples: Sample[]; timer: ReturnType<typeof setInterval> };
};
declare const performance: { now(): number };

describe.skipIf(CHROMIUM === undefined)('PANT-3430 2D layered face on the Meet camera (real Chromium)', () => {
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
    await page.addInitScript({ content: liveFaceKitScript() });
    await page.addInitScript(installVoice, { ...CAMERA, displayName: 'Ember · Front desk' });
    await page.goto(MEET_LINK);
    await page.evaluate(() => window.fake.join());
    await page.waitForFunction(() => window.fake.ready(), undefined, { timeout: 20_000 });
    // Read the camera's own canvas every 5 ms at the three parts, with the page's clock.
    await page.evaluate((points) => {
      const canvas = window.cardeaCamera?.picture as {
        getContext(kind: '2d'): {
          getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
        };
      };
      const ctx = canvas.getContext('2d');
      const read = (p: { x: number; y: number }) => Array.from(ctx.getImageData(p.x, p.y, 1, 1).data.slice(0, 3));
      const samples: Sample[] = [];
      const timer = setInterval(() => {
        samples.push({
          t: performance.now(),
          brows: read(points.brows) as Rgb,
          eyes: read(points.eyes) as Rgb,
          mouth: read(points.mouth) as Rgb,
        });
      }, 5);
      window.watch = { samples, timer };
    }, POINTS);
    return page;
  }

  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const now = (page: Page) => page.evaluate(() => performance.now());
  const samples = (page: Page, from = 0) =>
    page.evaluate((since) => (window.watch?.samples ?? []).filter((s) => s.t >= since), from);
  const look = (s: Sample) =>
    `${nearest(s.eyes, EYE_COLOURS)}/${nearest(s.brows, BROW_COLOURS)}/${nearest(s.mouth, MOUTH_COLOURS)}`;
  /** The look drawn most often since `from`. */
  const mostly = (list: Sample[]) => {
    const counts = new Map<string, number>();
    for (const s of list) counts.set(look(s), (counts.get(look(s)) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  };

  it('blinks: the eyes close fully and open again', async () => {
    const page = await meeting();
    await pause(6_000);
    const eyes = new Set((await samples(page)).map((s) => nearest(s.eyes, EYE_COLOURS)));
    expect(eyes).toContain('closed');
    expect(eyes).toContain('open');
  }, 30_000);

  it('draws a different mouth for each of the five vowels the voice sings', async () => {
    const page = await meeting();
    await page.evaluate(() => window.cardeaCamera?.setState('speaking'));
    const mouths: Record<string, string | undefined> = {};
    for (const shape of SHAPES) {
      const from = await now(page);
      await page.evaluate((wav) => window.cardeaVoice.play(wav), vowelWav(VOWELS[shape], 0.6));
      // Skip the first 150 ms while the mouth moves into the vowel.
      const held = (await samples(page, from + 150)).filter((s) => s.t <= from + 550);
      const counts = new Map<string, number>();
      for (const s of held) {
        const m = nearest(s.mouth, MOUTH_COLOURS);
        counts.set(m, (counts.get(m) ?? 0) + 1);
      }
      mouths[shape] = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
      await pause(200);
    }
    expect(mouths).toEqual({ aa: 'D', ih: 'C', ou: 'F', ee: 'B', oh: 'E' });
  }, 30_000);

  it('shuts the mouth within 150 ms of an interruption', async () => {
    const page = await meeting();
    await page.evaluate(() => window.cardeaCamera?.setState('speaking'));
    const playing = page.evaluate((wav) => window.cardeaVoice.play(wav), vowelWav(VOWELS.aa, 3));
    await pause(800);
    const open = await samples(page, (await now(page)) - 200);
    expect(open.some((s) => nearest(s.mouth, MOUTH_COLOURS) === 'D')).toBe(true);
    const cut = await page.evaluate(() => {
      window.cardeaVoice.stop();
      return performance.now();
    });
    await playing;
    await pause(400);
    const after = await samples(page, cut);
    const shut = after.find((s) => nearest(s.mouth, MOUTH_COLOURS) === 'X');
    expect(shut).toBeDefined();
    expect((shut?.t ?? Number.POSITIVE_INFINITY) - cut).toBeLessThanOrEqual(150);
    // And it stays shut.
    expect(after.filter((s) => s.t > cut + 150).every((s) => nearest(s.mouth, MOUTH_COLOURS) === 'X')).toBe(true);
  }, 30_000);

  it('gives each conversation state its own look', async () => {
    const page = await meeting();
    const looks: Record<string, string | undefined> = {};
    for (const state of ['idle', 'listening', 'thinking', 'pleased', 'sorry', 'confused', 'goodbye']) {
      await page.evaluate((s) => window.cardeaCamera?.setState(s), state);
      await pause(500);
      looks[state] = mostly(await samples(page, (await now(page)) - 150));
    }
    await page.evaluate(() => window.cardeaCamera?.setState('speaking'));
    const from = await now(page);
    await page.evaluate((wav) => window.cardeaVoice.play(wav), vowelWav(VOWELS.aa, 0.6));
    looks.speaking = mostly((await samples(page, from + 200)).filter((s) => s.t <= from + 550));
    expect(looks).toEqual({
      idle: 'open/neutral/X',
      listening: 'wide/neutral/X',
      thinking: 'open/furrowed/X',
      pleased: 'squint/raised/X',
      sorry: 'open/raised/X',
      confused: 'wide/raised/X',
      goodbye: 'squint/neutral/X',
      speaking: 'open/neutral/D',
    });
    expect(new Set(Object.values(looks)).size).toBe(8);
  }, 30_000);
});
