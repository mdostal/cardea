// Frame times of the live face (PANT-3170) on this machine, idle and with every core busy, and whether the
// camera falls back to the stills. The joiner's own page scripts (the live-face kit and the voice and camera
// script) draw the model on a fake Meet page served here; no Google page is loaded and nothing is recorded.
// It is run by hand:
//
//   npx tsx apps/receptionist/scripts/research/live-face-bench.ts --model <file.glb|.vrm> [--seconds 20]
//       [--chrome <path> | --channel chrome] [--headed] [--load <workers>] [--out <results.json>]
//       [--sheet <vowels.png>]
//
// --model is a character's model, or the GNM OpenXR test head made by scripts/research/gnm-openxr-head-glb.mjs (cardea-ops repository).
// --channel chrome uses the desktop Chrome installed on the machine; --headed shows its window (and uses the
// GPU as a meeting would). --load is how many busy threads run while the second pass draws (default: one a
// core). The voice sings the vowels a, i, u, e and o in turn (PANT-3422) and the state cycles, so the mouth
// shapes and expressions keep moving; the page reads the mouth shapes from that voice 30 times a second, and
// the cost of one reading is measured in the page. --sheet draws the model saying each vowel, from the same
// voice through the analyser and driver, side by side in one PNG.

import { readFileSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform } from 'node:os';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';
import { chromium } from 'playwright-core';
import { installVoice } from '../../src/adapters/channel/meet-browser/meet-page.js';
import { createFaceDriver, type FaceDriver, type FrameBudgetStats } from '../../src/character/live-face/driver.js';
import {
  LIVE_FACE_BUDGET_MS,
  LIVE_FACE_COOLDOWN_MS,
  LIVE_FACE_MAX_FALLBACKS,
  type LiveFaceKit,
  type LiveFacePayload,
  liveFaceKitScript,
} from '../../src/character/live-face/index.js';
import { readFaceModel } from '../../src/character/live-face/model.js';
import { faceModelPayload } from '../../src/character/live-face/payload.js';
import type { FaceDocument } from '../../src/character/live-face/renderer.js';
import { createVoiceAnalyser } from '../../src/character/live-face/voice.js';

const MEET_LINK = 'https://meet.google.com/abc-defg-hij';
const PAGE = `<!doctype html><html><body><video id="tile" autoplay muted playsinline></video><script>
  window.join = async () => {
    const tile = document.getElementById('tile');
    tile.srcObject = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    await tile.play();
  };
</script></body></html>`;

/** The slice of the page's DOM the vowel sheet uses inside `page.evaluate` (no DOM lib in this project). */
interface SheetContext {
  fillStyle: string;
  font: string;
  textAlign: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  drawImage(
    image: unknown,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
}
declare const document: {
  createElement(tag: 'canvas'): {
    width: number;
    height: number;
    getContext(kind: '2d'): SheetContext | null;
    toDataURL(type: string): string;
  };
};

declare const window: {
  cardeaLiveFaceKit?: LiveFaceKit;
  join(): Promise<void>;
  cardeaVoice: { play(encoded: string): Promise<void> };
  cardeaCamera?: {
    setState(s: string): void;
    loadFace(p: LiveFacePayload): boolean;
    liveFace(): FrameBudgetStats | undefined;
  };
};

const { values } = parseArgs({
  options: {
    model: { type: 'string' },
    seconds: { type: 'string', default: '20' },
    chrome: { type: 'string' },
    channel: { type: 'string' },
    headed: { type: 'boolean', default: false },
    load: { type: 'string', default: String(cpus().length) },
    out: { type: 'string' },
    sheet: { type: 'string' },
  },
});
if (!values.model) {
  console.error('usage: live-face-bench.ts --model <file.glb|.vrm> [--seconds 20] [--channel chrome] [--headed]');
  process.exit(2);
}

// Formants (F1, F2, F3 in Hz) of an adult voice for the vowels the voice sings.
const VOWELS = {
  a: [800, 1250, 2600],
  i: [290, 2300, 3000],
  u: [330, 800, 2400],
  e: [480, 1900, 2600],
  o: [500, 880, 2500],
};
const VOICE_RATE = 24_000;

/** A vowel's waveform: harmonics of the pitch `f0` shaped by its three formant resonances. */
function vowel(formants: number[], f0: number, seconds: number): Float32Array {
  const out = new Float32Array(Math.round(VOICE_RATE * seconds));
  const bandwidths = [80, 100, 140];
  for (let h = 1; h * f0 < 4500; h++) {
    const fh = h * f0;
    let gain = 1 / h;
    for (let k = 0; k < 3; k++) {
      const f = formants[k] ?? 1000;
      gain /= Math.sqrt((fh * fh - f * f) ** 2 / f ** 4 + ((fh * (bandwidths[k] ?? 100)) / (f * f)) ** 2);
    }
    for (let i = 0; i < out.length; i++)
      out[i] = (out[i] ?? 0) + gain * Math.sin((2 * Math.PI * fh * i) / VOICE_RATE + h * 1.3);
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < out.length; i++) out[i] = ((out[i] ?? 0) / peak) * 0.55;
  return out;
}

/** The voice as a base64 WAV: the five vowels in turn, a syllable each, four syllables a second, like speech. */
function speech(seconds: number): string {
  const samples = new Float32Array(VOICE_RATE * seconds);
  const syllable = VOICE_RATE / 4;
  const shapes = Object.values(VOWELS);
  for (let at = 0, n = 0; at < samples.length; at += syllable, n++) {
    const sound = vowel(shapes[n % shapes.length] ?? VOWELS.a, 120 + (n % 3) * 15, 0.25);
    for (let i = 0; i < syllable && at + i < samples.length; i++) {
      samples[at + i] = (sound[i] ?? 0) * Math.max(0, Math.sin((i / syllable) * Math.PI)) ** 0.5;
    }
  }
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write('WAVEfmt ', 8, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(VOICE_RATE, 24);
  buf.writeUInt32LE(VOICE_RATE * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((v, i) => {
    buf.writeInt16LE(Math.round(v * 32_767), 44 + i * 2);
  });
  return buf.toString('base64');
}

type PassResult = FrameBudgetStats & { missedWhile: string[]; analyseMs: number };

async function pass(payload: LiveFacePayload, seconds: number): Promise<PassResult> {
  // A browser of its own for each pass: desktop Chrome quits when its last context closes.
  const browser = await launch();
  const context = await browser.newContext();
  try {
    await context.route('**/*', (route) =>
      route.request().url().startsWith(MEET_LINK)
        ? route.fulfill({ status: 200, contentType: 'text/html', body: PAGE })
        : route.abort(),
    );
    const page = await context.newPage();
    // tsx compiles with esbuild's keepNames: functions sent to the page as source call its `__name` helper.
    await page.addInitScript({ content: 'globalThis.__name = (fn) => fn;' });
    await page.addInitScript({ content: liveFaceKitScript() });
    await page.addInitScript(installVoice, {
      background: '#202733',
      states: {},
      displayName: 'Marlow · Front desk',
      faceBudget: {
        budgetMs: LIVE_FACE_BUDGET_MS,
        cooldownMs: LIVE_FACE_COOLDOWN_MS,
        maxFallbacks: LIVE_FACE_MAX_FALLBACKS,
      },
    });
    await page.goto(MEET_LINK);
    await page.evaluate(() => window.join());
    if (!(await page.evaluate((p) => window.cardeaCamera?.loadFace(p) ?? false, payload))) {
      throw new Error('the page could not draw the model (no WebGL?)');
    }
    const voice = speech(3);
    const states = ['listening', 'thinking', 'speaking', 'idle'];
    const end = Date.now() + seconds * 1000;
    const missedWhile: string[] = [];
    let misses = 0;
    for (let turn = 0; Date.now() < end; turn++) {
      const state = states[turn % states.length] ?? 'idle';
      await page.evaluate((s) => window.cardeaCamera?.setState(s), state);
      if (state === 'speaking') await page.evaluate((v) => window.cardeaVoice.play(v), voice);
      else await new Promise((resolve) => setTimeout(resolve, 1_500));
      const now = (await page.evaluate(() => window.cardeaCamera?.liveFace()))?.misses ?? 0;
      if (now > misses) missedWhile.push(`${state} (turn ${turn})`);
      misses = now;
    }
    const stats = await page.evaluate(() => window.cardeaCamera?.liveFace());
    if (!stats) throw new Error('no frame numbers from the page');
    // One reading of the mouth shapes in the page: 2048 samples of a sung vowel, as the camera reads them.
    const analyseMs = await page.evaluate(() => {
      const analyser = window.cardeaLiveFaceKit?.createVoiceAnalyser();
      if (!analyser) return Number.NaN;
      const wave = Float32Array.from({ length: 2048 }, (_, i) => Math.sin(i * 0.0157) * 0.3 + Math.sin(i * 0.1) * 0.1);
      for (let i = 0; i < 50; i++) analyser.analyse(wave, 48_000);
      const start = performance.now();
      for (let i = 0; i < 500; i++) analyser.analyse(wave, 48_000);
      return (performance.now() - start) / 500;
    });
    return { ...stats, missedWhile, analyseMs };
  } finally {
    await context.close().catch(() => {});
    await browser.close();
  }
}

/** The model saying each vowel, read from the sung vowel by the analyser and eased by the driver, in one PNG. */
async function vowelSheet(payload: LiveFacePayload, out: string): Promise<void> {
  const poses: { label: string; pose: ReturnType<FaceDriver['update']> }[] = [];
  for (const [label, formants] of [['closed', undefined], ...Object.entries(VOWELS)] as const) {
    const driver = createFaceDriver(1);
    const analyser = createVoiceAnalyser();
    driver.setState('speaking');
    driver.update(0);
    const sound = formants ? vowel(formants, 120, 0.5) : new Float32Array(VOICE_RATE / 2);
    for (let at = 33; at <= 400; at += 33) {
      const upTo = Math.round((at / 1000) * VOICE_RATE);
      driver.setVoice(analyser.analyse(sound.subarray(Math.max(0, upTo - 1024), upTo), VOICE_RATE), at);
    }
    // Eyes on the camera and the head still, so only the mouth differs between the pictures.
    const pose = driver.update(400);
    for (const k of ['blink', 'lookLeft', 'lookRight', 'lookUp', 'lookDown']) pose.weights[k] = 0;
    poses.push({ label, pose: { ...pose, yaw: 0, pitch: 0, roll: 0 } });
  }
  const browser = await launch();
  try {
    const page = await browser.newPage();
    await page.addInitScript({ content: 'globalThis.__name = (fn) => fn;' });
    await page.addInitScript({ content: liveFaceKitScript() });
    await page.route('**/*', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html>' }),
    );
    await page.goto(MEET_LINK);
    const png = await page.evaluate(
      ({ payload, poses }) => {
        const kit = window.cardeaLiveFaceKit;
        const renderer = kit?.createFaceRenderer(document as unknown as FaceDocument, payload, 1280, 720);
        if (!renderer) return undefined;
        const cell = 360;
        const sheet = document.createElement('canvas');
        sheet.width = cell * poses.length;
        sheet.height = cell + 40;
        const ctx = sheet.getContext('2d');
        if (!ctx) return undefined;
        ctx.fillStyle = '#202733';
        ctx.fillRect(0, 0, sheet.width, sheet.height);
        poses.forEach(({ label, pose }, i) => {
          renderer.draw(pose);
          // The lower half of the face, where the mouth is.
          ctx.drawImage(renderer.canvas, 460, 250, 360, 360, i * cell, 0, cell, cell);
          ctx.fillStyle = '#ffffff';
          ctx.font = '28px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(label, i * cell + cell / 2, cell + 30);
        });
        return sheet.toDataURL('image/png');
      },
      { payload, poses },
    );
    if (!png) throw new Error('the page could not draw the model (no WebGL?)');
    writeFileSync(out, Buffer.from(png.replace(/^data:image\/png;base64,/, ''), 'base64'));
  } finally {
    await browser.close();
  }
}

/** Threads that spin until stopped: a host busy with other work. */
function busy(count: number): () => Promise<void> {
  const workers = Array.from(
    { length: count },
    () => new Worker('for (;;) { Math.sqrt(Math.random()); }', { eval: true }),
  );
  return async () => {
    await Promise.all(workers.map((w) => w.terminate()));
  };
}

const read = readFaceModel(readFileSync(values.model));
if (!read.ok) {
  console.error(`cannot read ${values.model}: ${read.reason}`);
  process.exit(1);
}
const payload = faceModelPayload(read.model);
const seconds = Number(values.seconds);
const load = Number(values.load);

const launch = () =>
  chromium.launch({
    headless: !values.headed,
    ...(values.chrome ? { executablePath: values.chrome } : {}),
    ...(values.channel ? { channel: values.channel } : {}),
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
const probe = await launch();
const browserName = `${probe.browserType().name()} ${probe.version()}`;
await probe.close();
const results: Record<string, unknown> = {
  platform: `${platform()} ${arch()}`,
  cores: cpus().length,
  cpu: cpus()[0]?.model,
  browser: browserName,
  headed: values.headed,
  model: values.model,
  vertices: read.model.primitives.reduce((n, p) => n + p.positions.length / 3, 0),
  morphs: read.model.morphs.length,
  budgetMs: LIVE_FACE_BUDGET_MS,
  seconds,
};
if (values.sheet) {
  await vowelSheet(payload, values.sheet);
  console.log(`wrote ${values.sheet}`);
}
results.idle = await pass(payload, seconds);
const stop = busy(load);
try {
  results.loaded = { workers: load, ...(await pass(payload, seconds)) };
} finally {
  await stop();
}

const row = (name: string, s: PassResult) =>
  `| ${name} | ${s.frames} | ${s.p50.toFixed(1)} | ${s.p95.toFixed(1)} | ${s.max.toFixed(1)} | ${s.intervalP50.toFixed(1)} | ${s.intervalP95.toFixed(1)} | ${s.misses} | ${s.fallbacks}${s.strikes > 2 ? ' (rests long)' : ''} | ${s.analyseMs.toFixed(3)} |`;
console.log(JSON.stringify(results, null, 2));
console.log(
  [
    '',
    '| pass | live frames | render p50 ms | render p95 ms | render max ms | interval p50 ms | interval p95 ms | misses | fallbacks | mouth reading ms |',
    '|---|---|---|---|---|---|---|---|---|---|',
    row('idle', results.idle as PassResult),
    row(`${load} busy threads`, results.loaded as PassResult),
  ].join('\n'),
);
if (values.out) writeFileSync(values.out, `${JSON.stringify(results, null, 2)}\n`);
