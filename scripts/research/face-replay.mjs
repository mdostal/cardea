// PANT-3432. Run after build. Use compiled page functions because Playwright serialises them.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { chromium, devices } from 'playwright-core';
import { stringify } from 'yaml';
import { vrmBustBytes } from '../../apps/operator-ui/e2e/vrm-bust.ts';
import { loadMeetCamera } from '../../apps/receptionist/dist/adapters/channel/meet-browser/camera.js';
import { installVoice } from '../../apps/receptionist/dist/adapters/channel/meet-browser/meet-page.js';
import {
  LIVE_FACE_BUDGET_MS,
  LIVE_FACE_COOLDOWN_MS,
  LIVE_FACE_MAX_FALLBACKS,
  liveFaceKitScript,
} from '../../apps/receptionist/dist/character/live-face/index.js';
import { writeFace } from '../../apps/receptionist/src/assistants/store.ts';
import { defaultCharacterDir } from '../../apps/receptionist/src/character/default.ts';
import { importCharacterFromFolder } from '../../apps/receptionist/src/character/store.ts';
import { createPairing, formatCode } from '../../apps/receptionist/src/control/ui/pairing.ts';
import { SLUG } from '../../apps/receptionist/test/support/fake-providers.ts';
import { livePhone } from '../../apps/receptionist/test/support/live-phone.ts';
import { boxPng, discPng } from '../../apps/receptionist/test/support/png.ts';

function install(home) {
  const dir = mkdtempSync(join(tmpdir(), 'face-replay-'));
  try {
    cpSync(defaultCharacterDir(), dir, { recursive: true });
    const put = (name, data) => {
      writeFileSync(join(dir, name), data);
      return name;
    };
    const parts = (group, names, y0) =>
      Object.fromEntries(
        names.map((name, i) => [
          name,
          put(
            `${group}-${name}.png`,
            boxPng(256, [{ x0: 0.35, x1: 0.65, y0, y1: y0 + 0.06, rgb: [20 + i * 24, 40, 80] }]),
          ),
        ]),
      );
    const layers = {
      body: put('body.png', discPng(256, [180, 180, 180])),
      eyes: parts('eyes', ['open', 'closed', 'wide', 'squint'], 0.36),
      brows: parts('brows', ['neutral', 'raised', 'furrowed'], 0.25),
      mouth: parts('mouth', [...'ABCDEFGHX'], 0.65),
    };
    const models = [{ format: 'vrm', path: put('head.vrm', vrmBustBytes()) }];
    put('character.yaml', readFileSync(join(dir, 'character.yaml'), 'utf8') + stringify({ layers, models }));
    const result = importCharacterFromFolder(home, SLUG, dir, { adapter: 'character.local', source: 'test' });
    assert(result.ok, JSON.stringify(result.errors));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Each recorded turn is played as the assistant. Talk takes 16 kHz frames, Meet takes WAV.
const clips = [1, 2, 3].map((i) => {
  const wav = readFileSync(`scripts/live/questions/q${i}.wav`);
  const start = wav.indexOf('data') + 8;
  assert(start >= 8 && wav.readUInt32LE(24) === 24000);
  const samples = wav.readUInt32LE(start - 4) / 2;
  const pcm = Int16Array.from({ length: Math.floor((samples * 2) / 3) }, (_, j) =>
    wav.readInt16LE(start + 2 * Math.floor(j * 1.5)),
  );
  return { encoded: wav.toString('base64'), pcm };
});

export async function service() {
  let send;
  const phone = await livePhone({
    afterInit: async (h) => install(h.home),
    talkVoice: {
      ready: [SLUG],
      leg: () => ({
        session: Promise.resolve('face-replay'),
        ended: new Promise(() => {}),
        cancel() {},
        async join(agent) {
          send = agent;
          return async () => {};
        },
      }),
    },
  });
  return {
    phone,
    async speak({ pcm }) {
      const start = performance.now();
      for (let i = 0; i < pcm.length; i += 320) {
        send(pcm.slice(i, i + 320));
        await pause(Math.max(1, start + (i + 320) / 16 - performance.now()));
      }
    },
  };
}

async function talk(page, home, face) {
  await writeFace(home, SLUG, face);
  await page.goto('/ui/');
  await page.getByLabel('Pairing code').fill(formatCode(createPairing(home, { receptionists: [SLUG], name: null })));
  await page.getByRole('button', { name: 'Sign in' }).click();
  const link = page.getByRole('link', { name: 'Talk', exact: true });
  await link.waitFor();
  const start = performance.now();
  await link.click();
  const panel = page.locator(`.character-panel[data-face="${face}"]`);
  await panel
    .locator(face === '3d' ? 'canvas[data-drawn=true]' : face === '2d' ? '.layer-mouth' : 'img')
    .first()
    .waitFor();
  const startup = performance.now() - start;
  await page.getByRole('button', { name: 'Talk by voice' }).click();
  await page.getByText('Speak when you are ready.', { exact: false }).waitFor();
  return startup;
}

async function camera(page, home, face) {
  const { liveFace, ...config } = loadMeetCamera(
    home,
    SLUG,
    face,
    (reason) => {
      throw Error(reason);
    },
    {},
  );
  assert.equal(Boolean(liveFace), face === '3d');
  const url = 'https://meet.google.com/abc-defg-hij';
  await page.route('**/*', (route) =>
    route.request().url() === url
      ? route.fulfill({ contentType: 'text/html', body: '<video muted autoplay playsinline></video>' })
      : route.abort(),
  );
  await page.addInitScript({ content: liveFaceKitScript() });
  const faceBudget = {
    budgetMs: LIVE_FACE_BUDGET_MS,
    cooldownMs: LIVE_FACE_COOLDOWN_MS,
    maxFallbacks: LIVE_FACE_MAX_FALLBACKS,
  };
  await page.addInitScript(installVoice, { ...config, faceBudget });
  const start = performance.now();
  await page.goto(url);
  await page.evaluate(async (model) => {
    const tile = document.querySelector('video');
    tile.srcObject = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    if (model && !window.cardeaCamera.loadFace(model)) throw Error('camera rejected model');
    await tile.play();
  }, liveFace);
  await page.waitForFunction((mode) => mode === 'picture' || window.probe.draws > 0, face);
  return {
    startup: performance.now() - start,
    download: () => Buffer.byteLength(JSON.stringify({ ...config, liveFace })),
  };
}

export async function replay(page, app, meeting, face) {
  const home = app.phone.h.home;
  if (meeting) return camera(page, home, face);
  // Count decoded chunks as they arrive. Chromium can evict response bodies during playback.
  const network = await page.context().newCDPSession(page);
  const assets = new Set();
  let bytes = 0;
  network.on('Network.responseReceived', ({ requestId, response }) => {
    if (
      /^(image\/|model\/|application\/octet-stream)/.test(response.mimeType) ||
      new URL(response.url).pathname.includes('/assets/face-scene-')
    )
      assets.add(requestId);
  });
  network.on('Network.dataReceived', ({ requestId, dataLength }) => {
    if (assets.has(requestId)) bytes += dataLength;
  });
  await network.send('Network.enable');
  const startup = await talk(page, home, face);
  return { startup, download: () => bytes };
}

export async function play(page, app, meeting) {
  for (const clip of clips) {
    await page.evaluate(() => {
      window.probe.armed = true;
    });
    if (meeting) await page.evaluate((audio) => window.cardeaVoice.play(audio), clip.encoded);
    else await app.speak(clip);
    await pause(500);
    await page.evaluate(() => window.probe.finish());
  }
}

export async function launch(mobile, app) {
  const browser = await chromium.launch({
    args: [
      '--disable-gpu',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  try {
    const page = await browser.newPage({
      baseURL: app.phone.operatorUrl,
      ...(mobile ? devices['Pixel 5'] : { viewport: { width: 1280, height: 800 } }),
    });
    page.setDefaultTimeout(15000);
    return { browser, page };
  } catch (e) {
    await browser.close();
    throw e;
  }
}
