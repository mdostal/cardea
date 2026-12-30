// The character's own 3D face, live in the Talk page (PANT-3421), against the real service with a fake voice
// runtime: the receptionist wears a tiny VRM built here (e2e/vrm-bust.ts), a signed-in browser opens Talk and
// talks by voice, the page draws the model with WebGL (SwiftShader, no GPU), the mouth opens while the
// assistant's audio plays, and it is shut within 150 ms of the audio stopping when the operator talks over it.
//
// How it is measured: the bust's mouth is unlit pure red and has no area when shut, so the page counts red
// pixels on the face's canvas every 10 ms. The page also notes when each piece of the assistant's audio ends.
// The interruption is the moment the receptionist stops sending audio; the page's audio stops when what it had
// queued runs out, and the mouth must be shut (no red) at every sample taken 150 ms or more after that.
// The page runs with reduced motion, so only the mouth (and the expressions, which this bust has none of) can
// change what is drawn.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:face -w @cardea/operator-ui
//
// Screenshots (laptop and 390 px wide, the mouth open) go to CARDEA_UI_E2E_SHOTS, or a scratch directory.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { TalkLeg } from '../../receptionist/src/adapters/voice-runtime/livekit/phone.js';
import { writeFace } from '../../receptionist/src/assistants/store.js';
import { defaultCharacterDir } from '../../receptionist/src/character/default.js';
import { importCharacterFromFolder } from '../../receptionist/src/character/store.js';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { SLUG } from '../../receptionist/test/support/fake-providers.js';
import { type LivePhone, livePhone } from '../../receptionist/test/support/live-phone.js';
import { TALK_BY_VOICE, VOICE_LISTENING } from '../src/screens/Talk';

/** The large call button: "Call <name>" once the assistant's name is known (PANT-3518), else "Talk by voice". */
const CALL = new RegExp(`^(Call .+|${TALK_BY_VOICE})$`);

import { vrmBustBytes } from './vrm-bust';

/** The receptionist's voice: a long answer while asked, stopped when the operator talks over it. */
function fakeVoice() {
  const state = { interrupted: false, stoppedAt: 0, listening: false };
  let speaking: ReturnType<typeof setInterval> | undefined;
  let say: ((pcm: Int16Array) => void) | undefined;
  const quiet = () => {
    if (speaking) state.stoppedAt = Date.now();
    clearInterval(speaking);
    speaking = undefined;
  };
  const leg = (): TalkLeg => ({
    session: Promise.resolve('local-voice-face'),
    ended: new Promise<void>(() => {}),
    cancel: quiet,
    async join(agent, signal) {
      say = agent;
      signal.addEventListener('abort', quiet);
      return async (pcm) => {
        let peak = 0;
        for (const sample of pcm) peak = Math.max(peak, Math.abs(sample));
        if (state.listening && speaking && peak > 500) {
          quiet();
          state.interrupted = true;
        }
      };
    },
  });
  return {
    state,
    leg,
    /** A speech-like answer: a 220 Hz tone in 20 ms frames, loud and soft by syllable, until interrupted. */
    speak() {
      state.interrupted = false;
      state.listening = false;
      let t = 0;
      speaking = setInterval(() => {
        const frame = new Int16Array(320);
        for (let i = 0; i < frame.length; i += 1, t += 1) {
          const syllable = 0.35 + 0.65 * Math.abs(Math.sin((2 * Math.PI * 3 * t) / 16000));
          frame[i] = Math.round(12000 * syllable * Math.sin((2 * Math.PI * 220 * t) / 16000));
        }
        say?.(frame);
      }, 20);
    },
  };
}

const voice = fakeVoice();
let browser: Browser;
let phone: LivePhone;
const shots = process.env.CARDEA_UI_E2E_SHOTS || mkdtempSync(join(tmpdir(), 'cardea-live-face-'));
const step = (text: string) => process.stdout.write(`  - ${text}\n`);
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  browser = await chromium.launch({
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      // WebGL with no GPU: SwiftShader, as on a machine without graphics drivers.
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--autoplay-policy=no-user-gesture-required',
      // Headless Chromium paces frames at its own rate, as low as 30 a second on a busy machine, below the 24
      // drawn frames the face needs before it gives up for the picture; a real browser paces with the screen.
      '--disable-frame-rate-limit',
      '--disable-gpu-vsync',
    ],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  phone = await livePhone({
    talkVoice: { ready: [SLUG], leg: voice.leg },
    // The receptionist wears the default character with the test bust as its 3D model.
    async afterInit(h) {
      const source = mkdtempSync(join(tmpdir(), 'cardea-face-character-'));
      cpSync(defaultCharacterDir(), source, { recursive: true });
      writeFileSync(join(source, 'bust.vrm'), vrmBustBytes());
      const yaml = readFileSync(join(source, 'character.yaml'), 'utf8');
      writeFileSync(join(source, 'character.yaml'), `${yaml}models:\n  - format: vrm\n    path: bust.vrm\n`);
      const imported = importCharacterFromFolder(h.home, SLUG, source, { adapter: 'character.local', source: 'test' });
      if (!imported.ok) throw new Error('the test character did not import');
      // A new install draws the picture; this test is about the 3D face (PANT-3429).
      await writeFace(h.home, SLUG, '3d');
    },
  });
  mkdirSync(shots, { recursive: true });
});
afterAll(async () => {
  await browser?.close();
  await phone?.close();
});

interface Probe {
  samples: { t: number; red: number }[];
  ends: number[];
}

async function signIn(): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  await context.addInitScript(() => {
    const probe: Probe = { samples: [], ends: [] };
    (window as unknown as { __face: Probe }).__face = probe;
    // Keeps what WebGL drew readable after it is shown, so the probe can count the mouth's pixels.
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, options?: object) {
      const extra = kind.startsWith('webgl') ? { ...options, preserveDrawingBuffer: true } : options;
      return (getContext as (kind: string, options?: object) => RenderingContext | null).call(this, kind, extra);
    } as typeof getContext;
    // When each piece of the assistant's audio stops playing.
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof start>) {
      this.addEventListener('ended', () => probe.ends.push(Date.now()));
      return start.apply(this, args);
    };
    // The mouth's red pixels on the face's canvas, every 10 ms (a negative count: no canvas to count on).
    const scratch = document.createElement('canvas');
    setInterval(() => {
      const face = document.querySelector<HTMLCanvasElement>('canvas.live-face');
      if (!face || face.width === 0) {
        probe.samples.push({ t: Date.now(), red: face ? -2 : -1 });
        return;
      }
      scratch.width = face.width;
      scratch.height = face.height;
      const g = scratch.getContext('2d', { willReadFrequently: true });
      if (!g) return;
      g.clearRect(0, 0, face.width, face.height);
      g.drawImage(face, 0, 0);
      const { data } = g.getImageData(0, 0, face.width, face.height);
      let red = 0;
      for (let i = 0; i < data.length; i += 4)
        if ((data[i] ?? 0) > 200 && (data[i + 1] ?? 0) < 60 && (data[i + 2] ?? 0) < 60) red += 1;
      probe.samples.push({ t: Date.now(), red });
    }, 10);
  });
  const page = await context.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') step(`page error: ${message.text()}`);
  });
  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/`);
  await page.getByLabel('Pairing code').fill(await pairingCode(phone.h.home));
  await page.getByRole('button', { name: 'Sign in' }).click();
  // A page opened before the sign-in is through would be the sign-in again.
  await page.getByRole('heading', { level: 1, name: 'Sign in' }).waitFor({ state: 'detached' });
  return page;
}

const probe = (page: Page) => page.evaluate(() => (window as unknown as { __face: Probe }).__face);
const since = async (page: Page, from: number) => (await probe(page)).samples.filter((s) => s.t >= from);

it('the character talks with the audio and stops within 150 ms of an interruption', async () => {
  const page = await signIn();
  page.setDefaultTimeout(30_000);
  await page.getByRole('link', { name: 'Talk', exact: true }).click();
  await page.getByRole('button', { name: CALL }).click();
  await page.getByText(VOICE_LISTENING).waitFor();

  // The model is drawn live, from the listener's model route, with no fallback line.
  await page.locator('.character-panel canvas.live-face[data-drawn="true"]').waitFor();
  expect(await page.locator('.live-face-note').count()).toBe(0);
  await settle(100);
  const drawn = Date.now();
  await settle(400);
  await expect.poll(async () => (await since(page, drawn)).length, { timeout: 10_000 }).toBeGreaterThan(10);
  const quiet = await since(page, drawn);
  expect(Math.max(...quiet.map((s) => s.red))).toBe(0);
  step('the 3D face is drawn, mouth shut while nobody speaks');

  // Speech: the mouth opens and moves with the audio.
  const spoke = Date.now();
  voice.speak();
  await expect
    .poll(async () => Math.max(0, ...(await since(page, spoke)).map((s) => s.red)), { timeout: 10_000 })
    .toBeGreaterThan(50);
  // Over the last 1.5 s it is open most of the time, in more than three sizes. Asked until it holds, because a
  // machine under load may draw only a few frames in any one stretch; a mouth stuck open never passes.
  let talking: number[] = [];
  let open = 0;
  await expect
    .poll(
      async () => {
        talking = (await since(page, Math.max(spoke + 500, Date.now() - 1500))).map((s) => s.red);
        open = talking.length === 0 ? 0 : talking.filter((red) => red > 0).length / talking.length;
        return open > 0.5 ? new Set(talking.map((red) => Math.round(red / 20))).size : 0;
      },
      { timeout: 15_000, interval: 250 },
    )
    .toBeGreaterThan(3);
  step(
    `the mouth moves with the words (open in ${Math.round(open * 100)}% of samples, up to ${Math.max(...talking)} px)`,
  );

  // Screenshots while it talks: a laptop and a phone 390 px wide.
  await page.screenshot({ path: join(shots, 'live-face-laptop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await settle(600);
  await page.screenshot({ path: join(shots, 'live-face-390.png') });
  await page.setViewportSize({ width: 1280, height: 800 });
  await settle(600);
  step(`screenshots in ${shots}`);

  // Interruption: the operator talks over the assistant; its audio stops and the mouth shuts.
  voice.state.listening = true;
  await expect.poll(() => voice.state.interrupted, { timeout: 10_000 }).toBe(true);
  const stoppedAt = voice.state.stoppedAt;
  await settle(500);
  const ends = (await probe(page)).ends.filter((t) => t >= stoppedAt - 100);
  expect(ends.length, 'the assistant audio played until the interruption').toBeGreaterThan(0);
  const audioEnded = Math.max(...ends);
  // Enough samples from 150 ms after the audio stopped (a busy page samples less often than every 10 ms).
  await expect.poll(async () => (await since(page, audioEnded + 150)).length, { timeout: 10_000 }).toBeGreaterThan(20);
  const { samples } = await probe(page);
  const lastOpen = Math.max(stoppedAt, ...samples.filter((s) => s.t >= stoppedAt && s.red > 0).map((s) => s.t));
  const after = samples.filter((s) => s.t >= audioEnded + 150);
  expect(
    after.filter((s) => s.red !== 0).map((s) => [s.t - audioEnded, s.red]),
    'samples (ms after the audio stopped, red pixels) with the mouth open or no face',
  ).toEqual([]);
  step(
    `interrupted: the audio stopped ${audioEnded - stoppedAt} ms after the receptionist did; the mouth was last open ` +
      `${lastOpen - audioEnded} ms after the audio stopped (${lastOpen - stoppedAt} ms after the receptionist)`,
  );
  expect(lastOpen - audioEnded).toBeLessThanOrEqual(150);
  await page.context().close();
});
