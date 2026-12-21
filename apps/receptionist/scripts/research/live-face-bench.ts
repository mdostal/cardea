// Frame times of the live face (PANT-3170) on this machine, idle and with every core busy, and whether the
// camera falls back to the stills. The joiner's own page scripts (the live-face kit and the voice and camera
// script) draw the model on a fake Meet page served here; no Google page is loaded and nothing is recorded.
// It is run by hand:
//
//   npx tsx apps/receptionist/scripts/research/live-face-bench.ts --model <file.glb|.vrm> [--seconds 20]
//       [--chrome <path> | --channel chrome] [--headed] [--load <workers>] [--out <results.json>]
//
// --model is a character's model, or the GNM OpenXR test head made by scripts/research/gnm-openxr-head-glb.mjs.
// --channel chrome uses the desktop Chrome installed on the machine; --headed shows its window (and uses the
// GPU as a meeting would). --load is how many busy threads run while the second pass draws (default: one a
// core). The voice plays a tone in a loop and the state cycles, so the mouth and expressions keep moving.

import { readFileSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform } from 'node:os';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';
import { chromium } from 'playwright-core';
import { installVoice } from '../../src/adapters/channel/meet-browser/meet-page.js';
import type { FrameBudgetStats } from '../../src/character/live-face/driver.js';
import {
  LIVE_FACE_BUDGET_MS,
  LIVE_FACE_COOLDOWN_MS,
  LIVE_FACE_MAX_FALLBACKS,
  type LiveFacePayload,
  liveFaceKitScript,
} from '../../src/character/live-face/index.js';
import { readFaceModel } from '../../src/character/live-face/model.js';
import { faceModelPayload } from '../../src/character/live-face/payload.js';

const MEET_LINK = 'https://meet.google.com/abc-defg-hij';
const PAGE = `<!doctype html><html><body><video id="tile" autoplay muted playsinline></video><script>
  window.join = async () => {
    const tile = document.getElementById('tile');
    tile.srcObject = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    await tile.play();
  };
</script></body></html>`;

declare const window: {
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
  },
});
if (!values.model) {
  console.error('usage: live-face-bench.ts --model <file.glb|.vrm> [--seconds 20] [--channel chrome] [--headed]');
  process.exit(2);
}

function tone(seconds: number): string {
  const rate = 24_000;
  const samples = rate * seconds;
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVEfmt ', 8, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    // A syllable rhythm: loudness rises and falls four times a second, like speech.
    const envelope = Math.max(0, Math.sin((i / rate) * Math.PI * 4));
    buf.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * 180) * 18_000 * envelope), 44 + i * 2);
  }
  return buf.toString('base64');
}

async function pass(payload: LiveFacePayload, seconds: number): Promise<FrameBudgetStats & { missedWhile: string[] }> {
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
      displayName: 'Ember · Front desk',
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
    const voice = tone(3);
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
    return { ...stats, missedWhile };
  } finally {
    await context.close().catch(() => {});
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
results.idle = await pass(payload, seconds);
const stop = busy(load);
try {
  results.loaded = { workers: load, ...(await pass(payload, seconds)) };
} finally {
  await stop();
}

const row = (name: string, s: FrameBudgetStats) =>
  `| ${name} | ${s.frames} | ${s.p50.toFixed(1)} | ${s.p95.toFixed(1)} | ${s.max.toFixed(1)} | ${s.intervalP50.toFixed(1)} | ${s.intervalP95.toFixed(1)} | ${s.misses} | ${s.fallbacks}${s.permanent ? ' (stays on stills)' : ''} |`;
console.log(JSON.stringify(results, null, 2));
console.log(
  [
    '',
    '| pass | live frames | render p50 ms | render p95 ms | render max ms | interval p50 ms | interval p95 ms | misses | fallbacks |',
    '|---|---|---|---|---|---|---|---|---|',
    row('idle', results.idle as FrameBudgetStats),
    row(`${load} busy threads`, results.loaded as FrameBudgetStats),
  ].join('\n'),
);
if (values.out) writeFileSync(values.out, `${JSON.stringify(results, null, 2)}\n`);
