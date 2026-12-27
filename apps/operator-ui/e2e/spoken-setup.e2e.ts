// From the start page to a spoken call with the assistant it made, with a fake microphone and nothing typed
// (PANT-3525, after PANT-3518): a new install with no receptionist opens the start page, "Talk it through" holds the
// setup interview by voice on the setup helper's Google key, the notes fill in, Create and Approve make the
// assistant, and its card's "Call <name>" talks to it by voice and ends. It runs against the real service: the
// intake model is scripted behind the real model descriptor, Google's listener and voice are fakes that hear the
// page's microphone, and the new assistant's voice leg is a fake one.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:service -w @cardea/operator-ui
//   CARDEA_UI_E2E_SHOTS=<folder> also leaves screenshots of every step, desktop and phone.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { LlmAdapter, LlmRequest, LlmResponse, Secret, TtsAdapter } from '@cardea/conversation';
import { secretKey } from '@cardea/conversation';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createLocalSecretBackend } from '../../receptionist/src/adapters/secrets-local.js';
import type { TalkLeg } from '../../receptionist/src/adapters/voice-runtime/livekit/phone.js';
import type { StreamingStt } from '../../receptionist/src/contracts/meeting.js';
import { prepareInstance } from '../../receptionist/src/core/init.js';
import type { HomePath } from '../../receptionist/src/home/resolve.js';
import type { IntakeDecision } from '../../receptionist/src/intake/session.js';
import { saveInstallModel } from '../../receptionist/src/settings/install-model.js';
import { SETUP_HELPER_SLUG } from '../../receptionist/src/setup-chat/helper.js';
import { type FakeInstall, fakeInstall } from '../../receptionist/test/support/fake-providers.js';
import { TALK_BY_VOICE, VOICE_LISTENING, VOICE_STOPPED } from '../src/screens/Talk';
import { FIRST_TITLE } from '../src/setup/first/FirstFive';
import { START_TALK } from '../src/setup/paths';

/** Invented, and put together here so that the repository scan finds none. */
const GOOGLE_KEY = ['google', 'test', 'key', 'not', 'real'].join('-');
const MODEL_KEY = ['SENTINEL', 'MODEL', 'KEY', '0000000000000000'].join('-');
/** The receptionist the interview drafts: "Front desk" gives this short name, and Robin is its assistant. */
const MADE = 'front-desk';
const NAME = 'Robin';

type Note = IntakeDecision['notes'][number];
const note = (item: Note['item'], value: string, quote: string, more: Partial<Note> = {}): Note => ({
  item,
  about: 'company',
  value,
  quote,
  sure: true,
  choice: null,
  ...more,
});

/** What the person says, and what the scripted intake model notes and answers to it. */
const SPOKEN: { line: string; decision: Partial<IntakeDecision> }[] = [
  {
    line: 'We are Sample Bikes, we repair bicycles.',
    decision: {
      notes: [
        note('company_name', 'Sample Bikes', 'We are Sample Bikes'),
        note('business', 'a bicycle repair shop', 'we repair bicycles'),
      ],
      asks: { item: 'how_many', about: 'company', follow_up: false },
      say: 'A repair shop, nice. How many receptionists would you like?',
    },
  },
  {
    line: 'Just one, for our customers.',
    decision: {
      notes: [
        note('how_many', 'one', 'Just one'),
        note('purpose', 'answer customers', 'for our customers', { about: 'new:Front desk' }),
        note('levels', 'customers', 'for our customers', { about: 'new:Front desk', choice: 'outside' }),
      ],
      asks: { item: 'name', about: 'company', follow_up: false },
      say: 'One for customers. What should it be called?',
    },
  },
  {
    line: 'Call it Robin.',
    decision: { notes: [note('name', NAME, 'Call it Robin')], say: 'Robin it is.' },
  },
];

/**
 * The intake model: the decision for the newest spoken line the request carries, once each, and a plain "Got it."
 * otherwise. Matching on the words, not the call order, keeps any other call to the install's model from taking a turn.
 */
function intakeModel(): LlmAdapter & { asked: number } {
  const answered = new Set<number>();
  const model = {
    id: 'llm.openai',
    asked: 0,
    async generate<T>(request: LlmRequest<T>): Promise<LlmResponse<T>> {
      model.asked += 1;
      const text = JSON.stringify(request);
      const newest = SPOKEN.findLastIndex(({ line }) => text.includes(line));
      const fresh = newest !== -1 && !answered.has(newest);
      if (fresh) answered.add(newest);
      const value: IntakeDecision = {
        notes: [],
        drop: [],
        agrees: false,
        asks: null,
        end: false,
        say: 'Got it.',
        ...(fresh ? SPOKEN[newest]?.decision : {}),
      };
      return { value: value as T, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'fake' };
    },
  };
  return model;
}

/** Google's listener and voice for the setup talk: it counts the microphone it is sent and says what it "heard". */
function google() {
  const state = { samples: 0, spoken: [] as string[], keys: [] as string[] };
  let heard: ((text: string) => void) | undefined;
  const speech: TtsAdapter = {
    id: 'tts.google',
    formats: ['wav'],
    maxChars: 2000,
    speak: async () => {
      throw new Error('streams');
    },
    async *stream({ text }) {
      state.spoken.push(text);
      yield Buffer.alloc(4800, 1);
    },
  };
  const listening = (key: Secret): StreamingStt => {
    state.keys.push(key.reveal());
    return (final) => {
      heard = final;
      return {
        push: (samples) => {
          state.samples += samples.length;
        },
        close: () => {},
      };
    };
  };
  return {
    state,
    seam: { speech, listening },
    /** The words the person spoke, as the listener writes them down. */
    say: (text: string) => heard?.(text),
  };
}

/** The new assistant's voice, with no LiveKit: it hears the microphone and speaks while asked to. */
function fakeVoice() {
  const state = { heard: 0, loudest: 0, ended: false };
  let say: ((pcm: Int16Array) => void) | undefined;
  let speaking: ReturnType<typeof setInterval> | undefined;
  const leg = (): TalkLeg => ({
    session: Promise.resolve('local-voice-e2e'),
    ended: new Promise<void>(() => {}),
    cancel: () => {
      clearInterval(speaking);
      state.ended = true;
    },
    async join(agent, signal) {
      say = agent;
      signal.addEventListener('abort', () => {
        clearInterval(speaking);
        state.ended = true;
      });
      return async (pcm) => {
        state.heard += 1;
        for (const sample of pcm) state.loudest = Math.max(state.loudest, Math.abs(sample));
      };
    },
  });
  return {
    state,
    leg,
    /** The assistant answers: a 440 Hz tone in 20 ms frames. */
    speak() {
      let t = 0;
      speaking = setInterval(() => {
        const frame = new Int16Array(320);
        for (let i = 0; i < frame.length; i += 1)
          frame[i] = Math.round(8000 * Math.sin((2 * Math.PI * 440 * t++) / 16000));
        say?.(frame);
      }, 20);
    },
  };
}

const listener = google();
const voice = fakeVoice();
const model = intakeModel();
let browser: Browser;
let h: FakeInstall;
let operatorUrl: string;
const shots = process.env.CARDEA_UI_E2E_SHOTS;
let pictures = 0;
/** The page as it stands at desktop and phone size; the size a step runs at is put back after. */
async function picture(page: Page, name: string): Promise<void> {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  pictures += 1;
  const back = page.viewportSize();
  for (const [size, viewport] of [
    ['desktop', { width: 1440, height: 900 }],
    ['mobile', { width: 390, height: 844 }],
  ] as const) {
    await page.setViewportSize(viewport);
    // The window as tall as the page: a bar that stays at the bottom of the window is then drawn at the end.
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: viewport.width, height: Math.max(viewport.height, height) });
    await page.waitForTimeout(400);
    const file = `${size}-light-setup-${String(pictures).padStart(2, '0')}-${name}.png`;
    await page.screenshot({ path: join(shots, file), fullPage: true });
  }
  if (back) await page.setViewportSize(back);
}
const step = (text: string) => process.stdout.write(`  - ${text}\n`);

beforeAll(async () => {
  browser = await chromium.launch({
    // A fake microphone (a repeating tone) that is allowed without asking.
    args: ['--disable-gpu', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  // A new install: no receptionist, the install's model chosen, and a Google key the setup helper listens with.
  h = fakeInstall({ publicListener: false, talkGoogle: listener.seam, talkVoice: { ready: [MADE], leg: voice.leg } });
  const prepared = await prepareInstance(h.home);
  if (!prepared.ok) throw new Error(prepared.reason);
  await saveInstallModel(
    h.home,
    { adapter: 'llm.openai', settings: { model: 'gpt-5.4-mini' } },
    new Map([['API_KEY', MODEL_KEY]]),
  );
  const store = createLocalSecretBackend({ home: h.home as HomePath, env: {} });
  await store.write(secretKey(SETUP_HELPER_SLUG, 'stt.google', 'API_KEY'), GOOGLE_KEY);
  h.script(model);
  const started = await h.run(['start']);
  if (started.err !== '') throw new Error(started.err);
  const service = h.started[0];
  if (service === undefined) throw new Error('the service did not start');
  operatorUrl = service.operatorUrl;
});
afterAll(async () => {
  await browser?.close();
  await h?.close();
});

async function openHere(): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  // Counts the audio the page plays, so the test hears what a person would.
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
  await page.goto(`${new URL(operatorUrl).origin}/ui/`);
  return page;
}

const played = (page: Page) =>
  page.evaluate(() => (window as unknown as { __played: { started: number } }).__played.started);

it('start page, spoken setup, Create, then "Call Robin": all by voice and clicks, nothing typed', async () => {
  const page = await openHere();
  page.setDefaultTimeout(20_000);
  // Every operation the page sends: none of them may be the typed path (talk.start, talk.say, setup.chat.say).
  const operations: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/v1/operations/')) operations.push(pathname.slice('/api/v1/operations/'.length));
  });
  // From here on no key is pressed and no box is filled.
  let typed = 0;
  await page.exposeFunction('__typed', () => {
    typed += 1;
  });
  await page.evaluate(() => {
    const count = () => (window as unknown as { __typed(): void }).__typed();
    document.addEventListener('keydown', count, true);
    document.addEventListener('input', count, true);
  });

  // The start page: a new install is sent there, and "Talk it through" is one of its other ways.
  await page.getByRole('heading', { name: FIRST_TITLE }).waitFor();
  await picture(page, 'start');
  await page.getByRole('link', { name: START_TALK }).click();
  await page.getByRole('heading', { name: 'Talk it through' }).waitFor();
  await picture(page, 'talk');
  step('a new install opened the start page, and "Talk it through" the setup talk');

  // The setup talk by voice: one click asks for the microphone, and the helper greets.
  const before = await played(page);
  await page.getByRole('button', { name: TALK_BY_VOICE }).click();
  await page.getByText(VOICE_LISTENING).waitFor();
  await expect.poll(() => listener.state.spoken.length, { timeout: 10_000 }).toBeGreaterThan(0);
  await expect.poll(() => played(page), { timeout: 10_000 }).toBeGreaterThan(before);
  expect(listener.state.keys).toEqual([GOOGLE_KEY]);
  step('one click connected the microphone, and the page played the greeting');

  // Each line is spoken into the fake microphone: once the listener has heard more of it, it writes the line down,
  // and the scripted intake model notes it and answers.
  for (const { line, decision } of SPOKEN) {
    const samples = listener.state.samples;
    await expect.poll(() => listener.state.samples, { timeout: 10_000 }).toBeGreaterThan(samples);
    // The voice can stream each sentence separately. Only count speech from this turn.
    const first = listener.state.spoken.length;
    listener.say(line);
    await expect.poll(() => listener.state.spoken.slice(first).join(' '), { timeout: 15_000 }).toContain(decision.say);
  }
  expect(model.asked).toBeGreaterThanOrEqual(SPOKEN.length);
  step(`spoke ${SPOKEN.length} lines; the intake model noted each and the helper answered`);

  // The notes fill in beside the talk.
  const notes = page.locator('section[aria-labelledby="talk-notes"]');
  await expect.poll(() => notes.innerText(), { timeout: 15_000 }).toContain('Sample Bikes');
  expect(await notes.innerText()).toContain(NAME);
  step('the notes show what was said');
  await picture(page, 'talking');

  // End the talk, then read the draft. A talk the helper marked finished opens the draft by itself; an open one
  // offers it once a receptionist is drafted.
  await page.getByRole('button', { name: 'End', exact: true }).click();
  const reading = page.getByRole('heading', { name: 'Here is what I understood' });
  const offer = page.getByRole('button', { name: 'That is enough, show me the draft' });
  await reading.or(offer).first().waitFor();
  if (await offer.isVisible()) await offer.click();
  await reading.waitFor();
  step('End ended the talk, and the draft opened');
  await picture(page, 'draft');

  // Create, then approve it on the same page (D110).
  await page.getByRole('button', { name: 'Create 1 receptionist' }).click();
  await page.getByText('Nothing is created yet. Read it once more, then approve.').waitFor();
  await picture(page, 'approve');
  await page.getByRole('button', { name: /^Approve/ }).click();
  const cards = page.getByRole('region', { name: 'Call your assistants' });
  const card = cards.locator(`article[data-slug="${MADE}"]`);
  await card.waitFor();
  step(`Create and Approve made ${MADE}, and its call card is shown`);
  await picture(page, 'made');

  // The call card: "Call Robin" talks to the new assistant by voice.
  const call = card.getByRole('button', { name: `Call ${NAME}`, exact: true });
  await call.waitFor();
  await call.click();
  await card.getByText(VOICE_LISTENING).waitFor();
  await expect.poll(() => voice.state.heard, { timeout: 10_000 }).toBeGreaterThan(10);
  await expect.poll(() => voice.state.loudest, { timeout: 10_000 }).toBeGreaterThan(500);
  step(`"Call ${NAME}" connected; the assistant heard the microphone (${voice.state.heard} frames)`);

  const heardBefore = await played(page);
  voice.speak();
  await expect.poll(() => played(page), { timeout: 10_000 }).toBeGreaterThan(heardBefore + 10);
  step('the page played the assistant');
  await picture(page, 'calling');

  await card.getByRole('button', { name: 'End', exact: true }).click();
  await card.getByText(VOICE_STOPPED.ended as string).waitFor();
  await expect.poll(() => voice.state.ended).toBe(true);
  step('End ended the call on both sides');

  // Nothing was typed, and nothing went the typed way.
  expect(typed).toBe(0);
  expect(operations).not.toContain('talk.start');
  expect(operations).not.toContain('talk.say');
  expect(operations).not.toContain('setup.chat.say');
  expect(operations).toContain('setup.talk.start');
  expect(operations).toContain('intake.apply');
  // The Google key stayed in the service.
  expect([await page.content(), h.logged()].join('\n')).not.toContain(GOOGLE_KEY);
  await page.context().close();
});
