// Talk by voice in the page, against the real service with a fake voice runtime (PANT-3415, D110): a signed-in
// browser opens Talk, clicks Talk by voice, its (fake) microphone is heard by the receptionist's voice leg, the
// assistant's audio is played in the page, speaking over the assistant stops it, and End ends the conversation
// on both sides. The browser session's token is in no address, answer, page or log line.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:service -w @cardea/operator-ui
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { TalkLeg } from '../../receptionist/src/adapters/voice-runtime/livekit/phone.js';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { SLUG } from '../../receptionist/test/support/fake-providers.js';
import { type LivePhone, livePhone } from '../../receptionist/test/support/live-phone.js';
import { TALK_BY_VOICE, VOICE_LISTENING, VOICE_STOPPED } from '../src/screens/Talk';

/** The large call button: "Call <name>" once the assistant's name is known (PANT-3518), else "Talk by voice". */
const CALL = new RegExp(`^(Call .+|${TALK_BY_VOICE})$`);

/**
 * The receptionist's voice, with no LiveKit: it hears the microphone, speaks a long answer while asked to, and
 * stops speaking when the operator talks over it, as the voice worker does.
 */
function fakeVoice() {
  const state = { heard: 0, loudest: 0, sent: 0, interrupted: false, ended: false, listening: false };
  let speaking: ReturnType<typeof setInterval> | undefined;
  let say: ((pcm: Int16Array) => void) | undefined;
  const quiet = () => {
    clearInterval(speaking);
    speaking = undefined;
  };
  const leg = (): TalkLeg => ({
    session: Promise.resolve('local-voice-e2e'),
    ended: new Promise<void>(() => {}),
    cancel: () => {
      quiet();
      state.ended = true;
    },
    async join(agent, signal) {
      say = agent;
      signal.addEventListener('abort', () => {
        quiet();
        state.ended = true;
      });
      return async (pcm) => {
        state.heard += 1;
        let peak = 0;
        for (const sample of pcm) peak = Math.max(peak, Math.abs(sample));
        state.loudest = Math.max(state.loudest, peak);
        // The operator speaking over the assistant interrupts it.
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
    /** The assistant starts a long answer: a 440 Hz tone in 20 ms frames, until interrupted. */
    speak() {
      let t = 0;
      speaking = setInterval(() => {
        const frame = new Int16Array(320);
        for (let i = 0; i < frame.length; i += 1)
          frame[i] = Math.round(8000 * Math.sin((2 * Math.PI * 440 * t++) / 16000));
        say?.(frame);
        state.sent += 1;
      }, 20);
    },
  };
}

const voice = fakeVoice();
let browser: Browser;
let phone: LivePhone;
const step = (text: string) => process.stdout.write(`  - ${text}\n`);
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  browser = await chromium.launch({
    // A fake microphone (a repeating tone) that is allowed without asking.
    args: ['--disable-gpu', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  phone = await livePhone({ talkVoice: { ready: [SLUG], leg: voice.leg } });
});
afterAll(async () => {
  await browser?.close();
  await phone?.close();
});

async function signIn(): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  // Counts the assistant's audio the page plays, so the test hears what a person would.
  await context.addInitScript(() => {
    const played = { started: 0 };
    (window as unknown as { __played: typeof played }).__played = played;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof start>) {
      played.started += 1;
      return start.apply(this, args);
    };
  });
  const page = await context.newPage();
  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/`);
  await page.getByLabel('Pairing code').fill(await pairingCode(phone.h.home));
  await page.getByRole('button', { name: 'Sign in' }).click();
  // A page opened before the sign-in is through would be the sign-in again.
  await page.getByRole('heading', { level: 1, name: 'Sign in' }).waitFor({ state: 'detached' });
  return page;
}

const played = (page: Page) =>
  page.evaluate(() => (window as unknown as { __played: { started: number } }).__played.started);

it('click, speak, hear, interrupt, end: a voice conversation in the Talk page', async () => {
  const page = await signIn();
  page.setDefaultTimeout(20_000);
  const seen: string[] = [];
  const addresses: string[] = [];
  page.on('request', (request) => addresses.push(request.url()));
  // The token the page sends in the socket's first message, to look for everywhere else.
  let token = '';
  page.on('websocket', (socket) => {
    addresses.push(socket.url());
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return;
      const hello = JSON.parse(payload) as { t?: string; token?: string };
      if (hello.t === 'start' && typeof hello.token === 'string') token = hello.token;
    });
  });
  // Every answer but the sign-in exchange, which is where the token is given.
  page.on('response', async (response) => {
    const { pathname } = new URL(response.url());
    if (pathname.startsWith('/api/') && pathname !== '/api/v1/ui/session') {
      seen.push(await response.text().catch(() => ''));
    }
  });

  await page.getByRole('link', { name: 'Talk', exact: true }).click();
  await page.getByRole('button', { name: CALL }).click();
  await page.getByText(VOICE_LISTENING).waitFor();
  step('one click asked for the microphone and connected');

  // Speak: the fake microphone reaches the receptionist's voice leg as 16 kHz PCM.
  await expect.poll(() => voice.state.heard, { timeout: 10_000 }).toBeGreaterThan(10);
  await expect.poll(() => voice.state.loudest, { timeout: 10_000 }).toBeGreaterThan(500);
  step(`the receptionist heard the microphone (${voice.state.heard} frames)`);

  // Hear: the assistant speaks and the page plays it.
  voice.speak();
  await expect.poll(() => played(page), { timeout: 10_000 }).toBeGreaterThan(10);
  step('the page played the assistant');

  // Interrupt: speaking over the assistant stops it, and the page stops playing it.
  voice.state.listening = true;
  await expect.poll(() => voice.state.interrupted, { timeout: 10_000 }).toBe(true);
  await settle(600);
  const after = await played(page);
  await settle(600);
  expect(await played(page)).toBe(after);
  step('speaking over the assistant stopped it');

  // End: both sides end, and the page says so.
  await page.getByRole('button', { name: 'End', exact: true }).click();
  await page.getByText(VOICE_STOPPED.ended as string).waitFor();
  await expect.poll(() => voice.state.ended).toBe(true);
  step('End ended the conversation on both sides');

  // The browser session's token: in no address, answer, page or log line.
  const everywhere = [...addresses, ...seen, await page.content(), phone.h.logged()].join('\n');
  expect(token.length).toBeGreaterThan(10);
  expect(everywhere).not.toContain(token);
  expect(addresses.filter((url) => url.includes('/api/v1/ui/voice')).every((url) => !url.includes('?'))).toBe(true);
  await page.context().close();
});
