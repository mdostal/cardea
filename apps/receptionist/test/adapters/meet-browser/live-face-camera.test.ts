// PANT-3170: the live face on the Meet camera, rendered by a real Chromium.
//
// The joiner's own page scripts (the live-face kit and the voice and camera script) run on a fake
// meeting page served here for meet.google.com: no Google page is ever loaded. The model is the small
// rigged test head from `test/support/face-model.ts`, marked as a test model so the camera says so.
// Frames are sampled from the track the page gets from `getUserMedia`, as Meet would get them.
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installVoice, type MeetCameraBoot } from '../../../src/adapters/channel/meet-browser/meet-page.js';
import type { FrameBudgetStats } from '../../../src/character/live-face/driver.js';
import {
  LIVE_FACE_BUDGET_MS,
  LIVE_FACE_COOLDOWN_MS,
  LIVE_FACE_MAX_FALLBACKS,
  type LiveFaceKit,
  type LiveFacePayload,
  liveFaceKitScript,
} from '../../../src/character/live-face/index.js';
import { readFaceModel } from '../../../src/character/live-face/model.js';
import { faceModelPayload } from '../../../src/character/live-face/payload.js';
import { faceModelBytes } from '../../support/face-model.js';
import { discPng } from '../../support/png.js';

const MEET_LINK = 'https://meet.google.com/abc-defg-hij';
const NOTICE = 'Test model: synthetic head, not the character';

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
  cardeaLiveFaceKit: LiveFaceKit;
  pose: string;
  words: string[];
  signs: { text: string; needs: number; room: number; end: number; edge: number }[];
  ownFillText?: (text: string, ...rest: number[]) => void;
  cardeaVoice: { play(encoded: string): Promise<void> };
  cardeaCamera?: {
    setState(state: string): void;
    loadFace(p: LiveFacePayload): boolean;
    liveFace(): FrameBudgetStats | undefined;
  };
};
interface Pen {
  fillText(text: string, ...rest: number[]): void;
  roundRect(...box: number[]): void;
  measureText(text: string): { width: number };
}
declare const CanvasRenderingContext2D: { prototype: Pen };
declare const HTMLCanvasElement: { prototype: { getContext(kind: string, ...rest: unknown[]): unknown } };

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
/** How many pixels differ clearly between two frames, inside a box of the 320x180 sample and outside `skip`. */
function changed(
  a: Uint8ClampedArray,
  b: Uint8ClampedArray,
  box: Box = { x0: 0, y0: 0, x1: 320, y1: 180 },
  skip?: Box,
): number {
  let count = 0;
  for (let y = box.y0; y < box.y1; y++) {
    for (let x = box.x0; x < box.x1; x++) {
      if (skip && x >= skip.x0 && x < skip.x1 && y >= skip.y0 && y < skip.y1) continue;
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

/** Pixels in the notice's colour (#fde68a) in the camera's top right, where the notice is drawn. */
function noticePixels(frame: Uint8ClampedArray): number {
  let count = 0;
  for (let y = 8; y < 20; y++) {
    for (let x = 160; x < 312; x++) {
      const i = (y * 320 + x) * 4;
      const [r = 0, g = 0, b = 0] = frame.slice(i, i + 3);
      // At quarter resolution, glyph edges blend with the dark banner. Count amber edges too.
      if (r > 120 && g > 110 && b < 190 && r - b > 35) count += 1;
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

/** The live face as the service sends it: the test head, read and packed by the joiner's own code. */
function payload(): LiveFacePayload {
  const read = readFaceModel(faceModelBytes({ testModel: NOTICE }));
  if (!read.ok) throw new Error(read.reason);
  return faceModelPayload(read.model);
}

const STILLS: MeetCameraBoot = {
  background: '#202733',
  states: { idle: `data:image/png;base64,${discPng(256, [90, 110, 200]).toString('base64')}` },
};

describe.skipIf(CHROMIUM === undefined)('PANT-3170 live face on the Meet camera (real Chromium)', () => {
  let browser: Browser;
  const contexts: BrowserContext[] = [];
  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: CHROMIUM,
      headless: true,
      // Software WebGL, so the test draws the same on a machine without a GPU.
      args: [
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

  /** The meeting page with the joiner's scripts, in the order `join` adds them, joined and showing frames. */
  async function meeting(
    faceBudget: NonNullable<MeetCameraBoot['faceBudget']>,
    options: { noWebgl?: boolean; breakable?: boolean; boot?: Partial<MeetCameraBoot> } = {},
  ): Promise<Page> {
    const context = await browser.newContext();
    contexts.push(context);
    await context.route('**/*', (route) =>
      route.request().url().startsWith(MEET_LINK)
        ? route.fulfill({ status: 200, contentType: 'text/html', body: FAKE_MEETING })
        : route.abort(),
    );
    const page = await context.newPage();
    if (options.noWebgl) {
      await page.addInitScript(() => {
        const own = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (this: unknown, kind: string, ...rest: unknown[]) {
          return kind.startsWith('webgl') ? null : own.call(this, kind, ...rest);
        };
      });
    }
    await page.addInitScript({ content: liveFaceKitScript() });
    if (options.breakable) {
      // The one driver of both faces, which throws from the moment `window.pose` says so.
      await page.addInitScript(() => {
        const kit = window.cardeaLiveFaceKit;
        const make = kit?.createFaceDriver;
        if (!make) return;
        kit.createFaceDriver = (...args) => {
          const driver = make(...args);
          const update = driver.update.bind(driver);
          driver.update = (now) => {
            if (window.pose === 'broken') throw new Error('no pose');
            return update(now);
          };
          return driver;
        };
      });
    }
    await page.addInitScript(installVoice, {
      ...STILLS,
      displayName: 'Marlow · Front desk',
      faceBudget,
      ...options.boot,
    });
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
  const live = {
    budgetMs: LIVE_FACE_BUDGET_MS,
    cooldownMs: LIVE_FACE_COOLDOWN_MS,
    maxFallbacks: LIVE_FACE_MAX_FALLBACKS,
  };

  it('draws the model in place of the stills, says it is a test model, and moves its mouth with the voice', async () => {
    // Exercise motion even when software WebGL misses 15 fps. The next test forces a budget miss.
    const page = await meeting({ ...live, budgetMs: 5_000 });
    await pause(300);
    const still = await sample(page);
    expect(noticePixels(still)).toBe(0);

    expect(await page.evaluate((p) => window.cardeaCamera?.loadFace(p), payload())).toBe(true);
    const drawing = await until(
      () => stats(page),
      (s) => (s?.frames ?? 0) >= 5,
      'live face frames',
    );
    expect(drawing?.onStills).toBe(false);
    await pause(200);
    const quiet = await sample(page);
    // The head is not the stills' disc, and the camera says the head is a stand-in.
    expect(changed(still, quiet)).toBeGreaterThan(2_000);
    expect(noticePixels(quiet)).toBeGreaterThan(100);

    // The mouth region: below the head's centre, in the middle of the tile.
    const mouth = { x0: 120, y0: 85, x1: 200, y1: 140 };
    await pause(150);
    const quietAgain = await sample(page);
    const idleMotion = changed(quiet, quietAgain, mouth);

    await page.evaluate(() => window.cardeaCamera?.setState('speaking'));
    const speaking = page.evaluate((tone) => window.cardeaVoice.play(tone), toneWav(2));
    let loudest = 0;
    for (let i = 0; i < 8; i++) {
      await pause(120);
      loudest = Math.max(loudest, changed(quiet, await sample(page), mouth));
    }
    await speaking;
    expect(loudest).toBeGreaterThan(Math.max(30, idleMotion * 2));

    const after = await stats(page);
    expect(after?.frames).toBeGreaterThan(drawing?.frames ?? 0);
    expect(after?.p50).toBeGreaterThan(0);
  }, 60_000);

  it('latency budgets and independent gaze, jaw and head motion on a bone-only camera track (PANT-3431)', async () => {
    const read = readFaceModel(faceModelBytes({ morphs: [], jawBone: 'skin', eyeBones: true }));
    if (!read.ok) throw new Error(read.reason);
    // Keep sampling through individual software WebGL stalls. Compare the median with the production budget.
    const page = await meeting({ ...live, budgetMs: 5_000 });
    expect(
      await page.evaluate((model) => {
        const kit = window.cardeaLiveFaceKit;
        const driver = kit.createFaceDriver();
        driver.update = () => ({
          weights: { [window.pose]: 1 },
          yaw: window.pose === 'turn' ? 20 : 0,
          pitch: 0,
          roll: 0,
        });
        kit.createFaceDriver = () => driver;
        window.pose = 'rest';
        return window.cardeaCamera?.loadFace(model);
      }, faceModelPayload(read.model)),
    ).toBe(true);
    const frame = async (pose: string) => {
      const before = (await stats(page))?.frames ?? 0;
      await page.evaluate((name) => {
        window.pose = name;
      }, pose);
      await until(
        () => stats(page),
        (s) => (s?.frames ?? 0) >= before + 5 && !s?.onStills,
        pose,
      );
      return sample(page);
    };
    const rest = await frame('rest');
    for (const pose of ['lookLeft', 'jawOpen', 'turn']) {
      expect(changed(rest, await frame(pose)), pose).toBeGreaterThan(5);
    }
    expect(changed(rest, await frame('rest'))).toBeLessThan(5);
    const timing = await stats(page);
    expect(timing?.onStills).toBe(false);
    // Like the call latency checks, measure with one worker in the dedicated gate step.
    if (process.env.CARDEA_LATENCY_BUDGETS === '1') {
      console.info('Bone-only camera draw times (ms)', timing);
      expect(timing?.p50).toBeLessThanOrEqual(LIVE_FACE_BUDGET_MS);
    }
  }, 60000);

  it('breathes and stirs in every part while it listens; a still picture does not (PANT-4482, PANT-4483)', async () => {
    const page = await meeting({ ...live, budgetMs: 5_000 });
    /** The most that changed from the first look, over three seconds. */
    const stir = async (boxes: Record<string, Box>, skip?: Box) => {
      const first = await sample(page);
      const most: Record<string, number> = {};
      for (let i = 0; i < 12; i++) {
        await pause(250);
        const now = await sample(page);
        for (const [name, box] of Object.entries(boxes))
          most[name] = Math.max(most[name] ?? 0, changed(first, now, box, skip));
      }
      return most;
    };
    const boxes = {
      head: { x0: 100, y0: 0, x1: 220, y1: 110 },
      chest: { x0: 120, y0: 120, x1: 200, y1: 150 },
      wing: { x0: 200, y0: 90, x1: 300, y1: 180 },
    };
    // The still picture blinks with a bar of 140x8 (35x2 here) for two frames of every sixty: that is no stirring.
    const blinkBar = { x0: 141, y0: 79, x1: 179, y1: 83 };
    await pause(300);
    for (const [name, moved] of Object.entries(await stir(boxes, blinkBar)))
      expect(moved, `still ${name}`).toBeLessThan(5);
    const read = readFaceModel(faceModelBytes({ figure: true }));
    if (!read.ok) throw new Error(read.reason);
    expect(await page.evaluate((p) => window.cardeaCamera?.loadFace(p), faceModelPayload(read.model))).toBe(true);
    await page.evaluate(() => window.cardeaCamera?.setState('listening'));
    await until(
      () => stats(page),
      (s) => (s?.frames ?? 0) >= 10,
      'live face frames',
    );
    const moved = await stir(boxes);
    expect(moved.head).toBeGreaterThan(60);
    expect(moved.chest).toBeGreaterThan(5);
    expect(moved.wing).toBeGreaterThan(20);
  }, 60_000);

  it("shows the operator's own label as written, without the state, and everybody else's name with it", async () => {
    const cues = { listening: { label: 'Listening', colour: '#7dd3a8' } };
    /** Every word drawn on the camera, on the still picture and then on the live face. */
    const words = async (boot: Partial<MeetCameraBoot>) => {
      const page = await meeting({ ...live, budgetMs: 5_000 }, { boot: { cues, ...boot } });
      const drawn = async () => {
        await page.evaluate(() => {
          const pen = CanvasRenderingContext2D.prototype;
          const own = window.ownFillText ?? pen.fillText;
          window.ownFillText = own;
          const seen: string[] = [];
          window.words = seen;
          pen.fillText = function (text: string, ...rest: number[]) {
            if (!seen.includes(text)) seen.push(text);
            own.call(this, text, ...rest);
          };
        });
        await pause(400);
        return page.evaluate(() => [...window.words].sort());
      };
      await page.evaluate(() => window.cardeaCamera?.setState('listening'));
      const still = await drawn();
      expect(await page.evaluate((p) => window.cardeaCamera?.loadFace(p), payload())).toBe(true);
      await until(
        () => stats(page),
        (s) => (s?.frames ?? 0) >= 3,
        'live face frames',
      );
      return { still, face: (await drawn()).filter((text) => text !== NOTICE) };
    };
    const label = 'Robin · Lighthouse Tours - Front desk';
    expect(await words({ displayName: label, asWritten: true })).toEqual({ still: [label], face: [label] });
    const usual = await words({ displayName: 'Robin (AI assistant)' });
    expect(usual.still).toContain('Listening');
    expect(usual.face).toContain('Listening');
    expect(usual.face.join(' ')).toContain('AI assistant');
  }, 60_000);

  it('keeps a long name readable: no squeezed letters, and every word inside the sign', async () => {
    const cues = { listening: { label: 'Listening', colour: '#7dd3a8' } };
    const long = 'Lighthouse Tours and Harbour Museum front desk';
    for (const boot of [
      { displayName: 'Robin (AI assistant)' },
      { displayName: `${long} (AI assistant)` },
      { displayName: `Robin · ${long}` },
      { displayName: `Robin · ${long} - bookings and group visits`, asWritten: true as const },
    ]) {
      const page = await meeting({ ...live, budgetMs: 5_000 }, { boot: { cues, ...boot } });
      await page.evaluate(() => window.cardeaCamera?.setState('listening'));
      expect(await page.evaluate((p) => window.cardeaCamera?.loadFace(p), payload())).toBe(true);
      await until(
        () => stats(page),
        (s) => (s?.frames ?? 0) >= 3,
        'live face frames',
      );
      await page.evaluate(() => {
        const pen = CanvasRenderingContext2D.prototype;
        const { fillText, roundRect } = pen;
        window.signs = [];
        let edge = 0;
        pen.roundRect = function (...box) {
          edge = (box[0] ?? 0) + (box[2] ?? 0);
          roundRect.apply(this, box);
        };
        pen.fillText = function (text, ...rest) {
          const needs = this.measureText(text).width;
          const [x = 0, , room = Number.POSITIVE_INFINITY] = rest;
          if (edge > 0) window.signs.push({ text, needs, room, end: x + Math.min(needs, room), edge });
          fillText.call(this, text, ...rest);
        };
      });
      const signs = await until(
        () => page.evaluate(() => window.signs),
        (list) => list.length >= 4,
        'the sign',
      );
      const drawn = signs.filter(({ text }) => text !== NOTICE);
      for (const { text, needs, room, end, edge } of drawn) {
        expect(needs, text).toBeLessThanOrEqual(room + 1);
        expect(end, text).toBeLessThanOrEqual(edge - 15);
        expect(edge, text).toBeLessThanOrEqual(1280);
      }
      const words = drawn.map(({ text }) => text);
      if (boot.displayName.includes('(AI')) expect(words).toContain('AI assistant');
      if (boot.asWritten) expect(words).toContain(boot.displayName);
      else expect(words).toContain('Listening');
    }
  }, 60_000);

  it('ends a very long name in an ellipsis, on the sign and on the still picture', async () => {
    const cues = { listening: { label: 'Listening', colour: '#7dd3a8' } };
    const wide = 'W'.repeat(105);
    const long = 'Lighthouse Tours and Harbour Museum front desk';
    for (const boot of [
      { displayName: `${long} (AI assistant) · ${long} and bookings` },
      { displayName: `${wide} (AI assistant)` },
      { displayName: wide, asWritten: true as const },
    ]) {
      const page = await meeting({ ...live, budgetMs: 5_000 }, { boot: { cues, ...boot } });
      await page.evaluate(() => {
        const pen = CanvasRenderingContext2D.prototype;
        const { fillText, roundRect } = pen;
        window.signs = [];
        let edge = 0;
        pen.roundRect = function (...box) {
          edge = (box[0] ?? 0) + (box[2] ?? 0);
          roundRect.apply(this, box);
        };
        pen.fillText = function (text, ...rest) {
          const needs = this.measureText(text).width;
          const [x = 0, , room = Number.POSITIVE_INFINITY] = rest;
          window.signs.push({ text, needs, room, end: x + Math.min(needs, room), edge });
          fillText.call(this, text, ...rest);
        };
      });
      /** What is written from now on, over a few pictures. */
      const drawn = async () => {
        await page.evaluate(() => window.signs.splice(0));
        return until(
          () => page.evaluate(() => window.signs),
          (list) => list.length >= 7,
          'the name',
        );
      };
      await page.evaluate(() => window.cardeaCamera?.setState('listening'));
      const still = await drawn();
      expect(await page.evaluate((p) => window.cardeaCamera?.loadFace(p), payload())).toBe(true);
      await until(
        () => stats(page),
        (s) => (s?.frames ?? 0) >= 3,
        'live face frames',
      );
      const sign = (await drawn()).filter(({ text }) => text !== NOTICE);
      for (const { text, needs, room } of [...still, ...sign]) expect(needs, text).toBeLessThanOrEqual(room + 1);
      for (const { end, edge } of sign) {
        expect(end).toBeLessThanOrEqual(edge - 15);
        // Two lines stay left of the middle; the operator's own single line may use the width of the picture.
        expect(edge).toBeLessThanOrEqual(boot.asWritten ? 1280 : 640);
      }
      const start = boot.displayName.slice(0, 8);
      for (const list of [still, sign]) {
        const name = list.find(({ text }) => text.startsWith(start))?.text ?? '';
        if (boot.displayName.startsWith(wide) || list === sign) expect(name).toContain('…');
        // What it is stays readable however long the name.
        if (!boot.asWritten) expect(list.map(({ text }) => text).join(' ')).toContain('AI assistant');
      }
    }
  }, 60_000);

  it('goes to the still picture with the name when the driver of both faces fails', async () => {
    const png = (rgb: [number, number, number]) => `data:image/png;base64,${discPng(256, rgb).toString('base64')}`;
    const page = await meeting(
      { ...live, budgetMs: 5_000 },
      {
        breakable: true,
        boot: { layers: { body: png([200, 60, 60]), eyes: {}, brows: {}, mouth: {} } as MeetCameraBoot['layers'] },
      },
    );
    await pause(300);
    /** The middle of the tile, and how many pixels of its lowest part are white letters. */
    const look = async () => {
      const frame = await sample(page);
      const i = (100 * 320 + 160) * 4;
      let letters = 0;
      for (let k = 148 * 320 * 4; k < frame.length; k += 4)
        if (Math.min(frame[k] ?? 0, frame[k + 1] ?? 0, frame[k + 2] ?? 0) > 180) letters += 1;
      return { middle: [...frame.slice(i, i + 3)], letters };
    };
    const layered = await look();
    expect(layered.middle[0]).toBeGreaterThan(150);
    expect(
      await page.evaluate((model) => {
        window.pose = 'broken';
        return window.cardeaCamera?.loadFace(model);
      }, payload()),
    ).toBe(true);
    await pause(500);
    const now = await look();
    // The still picture's own blue disc, not the body's red one and not the bare background.
    expect(now.middle[2]).toBeGreaterThan(150);
    expect(now.middle[0]).toBeLessThan(130);
    // The name in the quiet sign, which a still portrait wears instead of the old corner badge (PANT-4924).
    expect(now.letters).toBeGreaterThan(20);
    expect(await stats(page)).toMatchObject({ onStills: true, permanent: true });
  }, 60_000);

  it('goes to the still picture with the name when drawing the live face fails', async () => {
    const page = await meeting({ ...live, budgetMs: 5_000 });
    await pause(300);
    const still = await sample(page);
    expect(
      await page.evaluate((model) => {
        const kit = window.cardeaLiveFaceKit;
        const make = kit.createFaceRenderer;
        kit.createFaceRenderer = (...args) => {
          const renderer = make(...args);
          let drawn = 0;
          return (
            renderer && {
              canvas: renderer.canvas,
              draw: (pose) => {
                drawn += 1;
                if (drawn > 5) throw new Error('the driver of the graphics chip is gone');
                return renderer.draw(pose);
              },
            }
          );
        };
        return window.cardeaCamera?.loadFace(model);
      }, payload()),
    ).toBe(true);
    await until(
      () => stats(page),
      (s) => (s?.frames ?? 0) >= 5,
      'live face frames',
    );
    await pause(400);
    const frames = (await stats(page))?.frames;
    // The still picture and the name label, as before the live face came.
    const now = await sample(page);
    expect(changed(still, now)).toBeLessThan(500);
    expect(noticePixels(now)).toBe(0);
    await pause(300);
    expect(await stats(page)).toMatchObject({ frames, onStills: true, permanent: true });
  }, 60_000);

  it('falls back to the stills when frames miss the budget', async () => {
    // A budget no frame can keep: every live frame is a miss, so the camera goes to the stills.
    const page = await meeting({ budgetMs: 0.001, cooldownMs: 60_000, maxFallbacks: 3 });
    await pause(300);
    const still = await sample(page);
    expect(await page.evaluate((p) => window.cardeaCamera?.loadFace(p), payload())).toBe(true);
    const fell = await until(
      () => stats(page),
      (s) => (s?.fallbacks ?? 0) >= 1,
      'a fallback',
    );
    expect(fell?.onStills).toBe(true);
    await pause(300);
    const now = await sample(page);
    expect(changed(still, now)).toBeLessThan(500);
    expect(noticePixels(now)).toBe(0);
  }, 60_000);

  it('keeps the stills when the page has no WebGL', async () => {
    const page = await meeting(live, { noWebgl: true });
    await pause(300);
    const still = await sample(page);
    expect(await page.evaluate((p) => window.cardeaCamera?.loadFace(p), payload())).toBe(false);
    await pause(300);
    expect(await stats(page)).toBeUndefined();
    expect(changed(still, await sample(page))).toBeLessThan(500);
  }, 60_000);
});
