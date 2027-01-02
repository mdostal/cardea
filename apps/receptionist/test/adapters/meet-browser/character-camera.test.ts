// PANT-2801: the character on camera, by name and voice, in a scripted meeting.
//
// The joiner's own camera code (the page script the Google Meet joiner installs) runs in a real
// Chromium against a fake meeting page on this machine: every request the browser makes is answered
// here, so no Google page is ever loaded. The meeting runner joins through the meet-browser joiner,
// says its opening line and answers a caption; the character's state comes from the same
// `character.state` events the operator's live panel shows. Video frames are sampled from the track
// the page got from `getUserMedia`.
//
// Two characters are imported: the bundled default (one picture, no voice) and an invented maker's
// character (a picture per state, its own palette and voice).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Secret, type TtsAdapter } from '@cardea/conversation';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { loadMeetCameraConfig } from '../../../src/adapters/channel/meet-browser/camera.js';
import { googleMeet } from '../../../src/adapters/channel/meet-browser/google-meet.js';
import { createMeetBrowserJoiner } from '../../../src/adapters/channel/meet-browser/joiner.js';
import { MEET_BROWSER_ID } from '../../../src/adapters/channel/meet-browser/settings.js';
import { createGoogleSpeech } from '../../../src/adapters/tts/ai-sdk-speech.js';
import {
  GOOGLE_SPEECH_MAX_CHARS,
  GoogleSpeechSettingsSchema,
  TTS_GOOGLE_ID,
} from '../../../src/adapters/tts/google.js';
import { CHARACTER_STATE_LABELS } from '../../../src/character/cues.js';
import { defaultCharacterDir } from '../../../src/character/default.js';
import type { CharacterState } from '../../../src/character/format.js';
import { meetingSpeakingName } from '../../../src/character/meeting-name.js';
import { followCharacterState } from '../../../src/character/states.js';
import { importCharacterFromFolder, readInstalledCharacter } from '../../../src/character/store.js';
import { withCharacterVoice } from '../../../src/character/voice.js';
import { AI_ASSISTANT_SUFFIX } from '../../../src/contracts/meeting.js';
import { createEventBus } from '../../../src/events/bus.js';
import { runtimeEventSink } from '../../../src/events/instrument.js';
import type { SessionRef } from '../../../src/events/types.js';
import { type HomePath, resolveHome } from '../../../src/home/resolve.js';
import { createMeetingRunner, type MeetingRunnerClock } from '../../../src/meetings/runner.js';
import { createMemoryMeetingStore } from '../../../src/meetings/store-port.js';
import { ANSWERS_FOR, fakeHost, NAME, SALT } from '../../meetings/rig.js';
import { discPng } from '../../support/png.js';
import { findChromium } from './chromium.js';

const SLUG = 'front-desk';
const MEET_LINK = 'https://meet.google.com/abc-defg-hij';
/** The receptionist's own voice, which a character without one leaves in place. */
const OWN_VOICE = { model: 'gemini-3.8-flash-tts', voice: 'Kore' };
const MAKER = {
  name: 'Lantern',
  voice: {
    provider: 'google',
    model: 'gemini-2.5-flash-preview-tts',
    voice: 'Puck',
    instructions: 'Warm and unhurried.',
  },
};

const CHROMIUM = findChromium();

/** Half a second of a tone, as Gemini speech answers: 24 kHz 16-bit mono WAV. */
function toneWav(): string {
  const rate = 24_000;
  const samples = rate / 2;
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
  for (let i = 0; i < samples; i += 1) {
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 12_000), 44 + i * 2);
  }
  return buf.toString('base64');
}

/** The fake meeting: a name box and a join button, then a leave button, captions and the receptionist's tile. */
const FAKE_MEETING = `<!doctype html>
<html><head><title>Fake meeting</title></head><body>
<div id="lobby">
  <input type="text" aria-label="Your name" id="name">
  <button aria-label="Turn off microphone"></button>
  <button id="join">Join now</button>
</div>
<div id="room" hidden>
  <button aria-label="Turn off microphone"></button>
  <button aria-label="Leave call" id="leave">Leave</button>
  <button id="cc">Turn on captions</button>
  <div class="uGOf1d">2</div>
  <video id="tile" autoplay muted playsinline width="320" height="180"></video>
  <div id="captions"></div>
</div>
<script>
  const fake = { name: '', tracks: [], captions: 0, left: false };
  window.fake = fake;
  const tile = document.getElementById('tile');
  document.getElementById('join').addEventListener('click', async () => {
    fake.name = document.getElementById('name').value;
    // As Meet does: a picture is asked for only when the list of devices has a camera (PANT-4774).
    const devices = await navigator.mediaDevices.enumerateDevices();
    const video = devices.some((device) => device.kind === 'videoinput');
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
    fake.tracks = stream.getTracks().map((track) => track.kind);
    tile.srcObject = stream;
    document.getElementById('lobby').hidden = true;
    document.getElementById('room').hidden = false;
    await tile.play().catch(() => {});
  });
  document.getElementById('cc').addEventListener('click', (e) => { e.target.textContent = 'Turn off captions'; });
  document.getElementById('leave').addEventListener('click', () => { fake.left = true; });
  fake.say = (speaker, text) => {
    const row = document.createElement('div');
    row.setAttribute('data-caption-id', String(++fake.captions));
    const who = document.createElement('span');
    who.setAttribute('data-speaker-name', '');
    who.textContent = speaker;
    const what = document.createElement('span');
    what.setAttribute('data-caption-text', '');
    what.textContent = text;
    row.append(who, what);
    document.getElementById('captions').append(row);
  };
  fake.ready = () => tile.readyState >= 2 && tile.videoWidth > 0;
  fake.sample = () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(tile, 0, 0, 320, 180);
    return Array.from(ctx.getImageData(0, 0, 320, 180).data);
  };
</script>
</body></html>`;

interface Fake {
  name: string;
  tracks: string[];
  left: boolean;
  say(speaker: string, text: string): void;
  ready(): boolean;
  sample(): number[];
}
declare const window: { fake: Fake; cardeaCamera?: { state(): string } };

/** RGB of every pixel, without alpha. */
const rgb = (rgba: readonly number[]) => rgba.filter((_, i) => i % 4 !== 3);

function notBlank(frame: readonly number[]): { distinct: number; spread: number } {
  const colours = new Set<string>();
  let min = 255;
  let max = 0;
  for (let i = 0; i < frame.length; i += 4) {
    const [r = 0, g = 0, b = 0] = frame.slice(i, i + 3);
    colours.add(`${r >> 3},${g >> 3},${b >> 3}`);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    min = Math.min(min, lum);
    max = Math.max(max, lum);
  }
  return { distinct: colours.size, spread: max - min };
}

/** How many pixels differ clearly between two frames. */
function changed(a: readonly number[], b: readonly number[]): number {
  const left = rgb(a);
  const right = rgb(b);
  let count = 0;
  for (let i = 0; i < left.length; i += 3) {
    const d =
      Math.abs((left[i] ?? 0) - (right[i] ?? 0)) +
      Math.abs((left[i + 1] ?? 0) - (right[i + 1] ?? 0)) +
      Math.abs((left[i + 2] ?? 0) - (right[i + 2] ?? 0));
    if (d > 60) count += 1;
  }
  return count;
}

/** Pixels that differ clearly outside the quiet sign, the lower-left 140x70 of the 320x180 tile. */
function changedOutsideSign(a: readonly number[], b: readonly number[]): number {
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

async function until<T>(read: () => Promise<T> | T, ok: (value: T) => boolean, what: string, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    // A page still loading has no context to evaluate in yet: that is a look that found nothing.
    const value = await Promise.resolve()
      .then(read)
      .catch(() => undefined);
    if (value !== undefined && ok(value)) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const realClock: MeetingRunnerClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout),
};

/** An invented maker's character: a disc per state in its own colours, a palette and a Gemini voice. */
function makerFolder(root: string): string {
  const folder = join(root, 'maker-character');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'idle.png'), discPng(256, [90, 110, 200]));
  writeFileSync(join(folder, 'listening.png'), discPng(256, [60, 170, 120], -40));
  writeFileSync(join(folder, 'speaking.png'), discPng(256, [230, 140, 50], 40));
  writeFileSync(join(folder, 'thinking.png'), discPng(256, [150, 150, 150], 0));
  writeFileSync(
    join(folder, 'character.yaml'),
    stringify({
      format_version: 1,
      name: MAKER.name,
      states: { idle: 'idle.png', listening: 'listening.png', speaking: 'speaking.png', thinking: 'thinking.png' },
      palette: { background: '#202733', primary: '#3fb27f', accent: '#f08a24' },
      persona: { role: 'Studio greeter', tone: 'Calm' },
      voice: MAKER.voice,
    }),
  );
  return folder;
}

/** The receptionist's speech, resolved as the service resolves it: its own choice with the character's voice applied. */
async function characterSpeech(home: HomePath, requests: Record<string, unknown>[]): Promise<TtsAdapter> {
  const choose = withCharacterVoice(home, async (_scope: string, capability: string) =>
    capability === 'tts' ? { adapterId: TTS_GOOGLE_ID, settings: OWN_VOICE, revision: 1 } : null,
  );
  const choice = await choose(SLUG, 'tts');
  expect(choice?.adapterId).toBe(TTS_GOOGLE_ID);
  const { model, voice, instructions } = GoogleSpeechSettingsSchema.parse(choice?.settings);
  const audio = toneWav();
  return createGoogleSpeech({
    id: TTS_GOOGLE_ID,
    model,
    voice,
    ...(instructions === undefined ? {} : { instructions }),
    formats: ['wav'],
    maxChars: GOOGLE_SPEECH_MAX_CHARS,
    apiKey: Secret.of('fake-speech-key-for-test'),
    retryDelaysMs: [],
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requests.push({ url, ...(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>) });
      if (url.includes(':streamGenerateContent')) {
        const data = Buffer.from(audio, 'base64').subarray(44).toString('base64');
        const event = { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/l16', data } }] } }] };
        return new Response(`data: ${JSON.stringify(event)}\n\n`, { status: 200 });
      }
      const parts = [{ inlineData: { mimeType: 'audio/wav', data: audio } }];
      return new Response(JSON.stringify({ candidates: [{ content: { parts } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
}

interface Scenario {
  title: string;
  install(root: string, home: HomePath): void;
  /** What every request to the speech provider carries. */
  voice: { model: string; voice: string; instructions?: string };
  /** One still portrait for every state: only the quiet sign shows the state (PANT-4924). */
  still?: boolean;
}

const SCENARIOS: Scenario[] = [
  {
    title: 'the bundled default character',
    install(_root, home) {
      const made = importCharacterFromFolder(home, SLUG, defaultCharacterDir(), {
        adapter: 'default',
        source: 'default',
      });
      expect(made.ok).toBe(true);
    },
    voice: OWN_VOICE,
    still: true,
  },
  {
    title: "a maker's character with its own pictures and voice",
    install(root, home) {
      const made = importCharacterFromFolder(home, SLUG, makerFolder(root), {
        adapter: 'character.local',
        source: 'maker',
      });
      expect(made.ok).toBe(true);
    },
    voice: { model: MAKER.voice.model, voice: MAKER.voice.voice, instructions: MAKER.voice.instructions },
  },
];

describe.skipIf(CHROMIUM === undefined)('PANT-2801 character on camera in a scripted meeting (real Chromium)', () => {
  let browser: Browser;
  const roots: string[] = [];
  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: CHROMIUM,
      headless: true,
      args: ['--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
    });
  });
  afterAll(async () => {
    await browser?.close();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  for (const scenario of SCENARIOS) {
    it(`${scenario.title}: named, voiced and drawn by state`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'cardea-p2801-'));
      roots.push(root);
      mkdirSync(join(root, 'home', 'receptionists'), { recursive: true });
      const home = resolveHome({ env: { CARDEA_HOME: join(root, 'home') } });
      scenario.install(root, home);
      const character = readInstalledCharacter(home, SLUG);
      expect(character).not.toBeNull();
      const characterName = character?.manifest.name ?? '';

      // Every request the browser makes is answered here: the fake meeting, and nothing else.
      const outside: string[] = [];
      let context: BrowserContext | undefined;
      const open = async () => {
        context = await browser.newContext();
        await context.route('**/*', async (route) => {
          const url = route.request().url();
          if (url.startsWith(MEET_LINK)) {
            return route.fulfill({ status: 200, contentType: 'text/html', body: FAKE_MEETING });
          }
          outside.push(url);
          return route.abort();
        });
        return context;
      };

      const requests: Record<string, unknown>[] = [];
      const speech = await characterSpeech(home, requests);
      const bus = createEventBus({ clock: realClock, characterHoldMs: 1_000 });
      const shown: CharacterState[] = [];
      bus.subscribe({ scopeId: SLUG }, (event) => {
        if (event.type === 'character.state') shown.push(event.data.state);
      });
      const drawn: CharacterState[] = [];
      const meet = googleMeet(join(root, 'browser'), async () => speech, realClock, open, {
        resolveCamera: () => loadMeetCameraConfig(home, SLUG),
        // As the service wires it: the camera follows the receptionist's `character.state` events.
        subscribeState: (onState) =>
          followCharacterState(bus, SLUG, (state) => {
            drawn.push(state);
            onState(state);
          }),
      });
      const joiner = createMeetBrowserJoiner({ botUrl: 'http://127.0.0.1:9', clock: realClock, meet });

      const fake = fakeHost(() => ({ say: 'Thank you. What would you like to book?' }));
      let session: SessionRef | undefined;
      const host = {
        async begin(init: Parameters<typeof fake.host.begin>[0]) {
          const conversation = await fake.host.begin(init);
          session = {
            scopeId: SLUG,
            sessionId: conversation.sessionId,
            channel: { kind: 'live', id: MEET_BROWSER_ID },
          };
          bus.publish({
            ...session,
            type: 'session.started',
            data: { contactId: 'guest', assurance: 'claimed', mode: 'screen', controls: [] },
          });
          return conversation;
        },
      };
      const runner = createMeetingRunner({
        scopeId: SLUG,
        // The name the service gives the runner for a meeting.
        receptionistName: meetingSpeakingName(NAME, character),
        answersFor: ANSWERS_FOR,
        salt: SALT,
        joiners: [{ id: MEET_BROWSER_ID, joiner }],
        clock: realClock,
        store: createMemoryMeetingStore(),
        host,
        events: bus,
        admitWaitSeconds: 60,
        onSpeech: (sessionId, speaker) => runtimeEventSink(bus, sessionId)({ type: 'speech', speaker }),
      });
      const run = runner.start({
        meetingId: 'meeting-p2801',
        source: { eventUid: 'evt-p2801' },
        target: { platform: 'google_meet', link: MEET_LINK },
      });

      try {
        const found = await until(
          () => context?.pages()[0],
          (p): p is Page => p !== undefined,
          'the meeting page',
        );
        if (!found) throw new Error('the meeting page is missing');
        const page: Page = found;
        await until(
          () => page.evaluate(() => window.fake.tracks.length),
          (n) => n === 2,
          'the camera and microphone',
        );

        // The name shown in the meeting is the character's.
        const fakeState = await page.evaluate(() => ({ name: window.fake.name, tracks: window.fake.tracks }));
        expect(fakeState.name).toBe(`${characterName} ${AI_ASSISTANT_SUFFIX}`);
        expect(fakeState.tracks.sort()).toEqual(['audio', 'video']);

        // The opening line introduces the character, in the character's voice; speaking shows on camera.
        await until(
          () => requests.length,
          (n) => n >= 1,
          'the opening line',
        );
        await until(() => drawn.includes('speaking'), Boolean, 'speaking on camera');
        const opening = JSON.stringify(requests[0]);
        expect(opening).toContain(`Hello, this is ${characterName} with ${ANSWERS_FOR}.`);

        // Somebody speaks to it by the character's name; it listens, then answers.
        await until(
          () => drawn.at(-1),
          (state) => state === 'idle',
          'the end of the opening line',
        );
        await page.evaluate((name) => window.fake.say('Guest', `${name}, I would like to book a time.`), characterName);
        await until(
          () => requests.length,
          (n) => n >= 2,
          'the answer',
          45_000,
        );
        expect(JSON.stringify(requests[1])).toContain('What would you like to book?');
        expect(drawn).toContain('listening');

        // Every turn reached the speech provider with the character's voice.
        expect(requests.length).toBeGreaterThanOrEqual(2);
        for (const request of requests) {
          expect(String(request.url)).toContain(scenario.voice.model);
          const body = JSON.stringify(request);
          expect(body).toContain(`"${scenario.voice.voice}"`);
          if (scenario.voice.instructions) expect(body).toContain(scenario.voice.instructions);
        }

        // The camera follows the same states as the operator's panel, in the same order.
        expect(drawn).toEqual(shown);

        // Frames sampled from the track the meeting got, in each state the operator panel can show.
        await until(() => page.evaluate(() => window.fake.ready()), Boolean, 'video frames');
        await until(
          () => drawn.at(-1),
          (state) => state === 'idle',
          'the end of the answer',
        );
        const frames = new Map<CharacterState, number[]>();
        for (const [signal, state] of [
          ['caller_speaking', 'listening'],
          ['agent_speaking', 'speaking'],
        ] as const) {
          if (!session) throw new Error('no session');
          bus.publish({ ...session, type: 'runtime.signal', data: { signal } });
          await until(
            () => page.evaluate(() => window.cardeaCamera?.state()),
            (now) => now === state,
            `the camera in ${state}`,
          );
          await new Promise((resolve) => setTimeout(resolve, 400));
          frames.set(state, await page.evaluate(() => window.fake.sample()));
        }
        if (!session) throw new Error('no session');
        bus.publish({ ...session, type: 'turn.heard', data: { turn: 2, modality: 'text' } });
        await until(
          () => page.evaluate(() => window.cardeaCamera?.state()),
          (now) => now === 'thinking',
          'the camera in thinking',
        );
        await new Promise((resolve) => setTimeout(resolve, 400));
        frames.set('thinking', await page.evaluate(() => window.fake.sample()));

        const pixels = 320 * 180;
        for (const [state, frame] of frames) {
          const look = notBlank(frame);
          expect(look.distinct, `${state} frame has more than a few colours`).toBeGreaterThan(8);
          expect(look.spread, `${state} frame is not flat`).toBeGreaterThan(60);
        }
        const listening = frames.get('listening') ?? [];
        const speaking = frames.get('speaking') ?? [];
        const thinking = frames.get('thinking') ?? [];
        if (scenario.still) {
          // A still portrait stays as it is (PANT-4924): the quiet sign says the state, and nothing else changes.
          for (const [other, frame] of [
            ['speaking', speaking],
            ['thinking', thinking],
          ] as const) {
            expect(changed(listening, frame), `the sign tells listening from ${other}`).toBeGreaterThan(10);
            expect(changedOutsideSign(listening, frame), `nothing but the sign changes for ${other}`).toBe(0);
          }
        } else {
          expect(changed(listening, speaking), 'listening and speaking look different').toBeGreaterThan(pixels * 0.01);
          expect(changed(listening, thinking), 'listening and thinking look different').toBeGreaterThan(pixels * 0.01);
        }
        expect(CHARACTER_STATE_LABELS.listening).not.toBe(CHARACTER_STATE_LABELS.speaking);

        // Nothing outside the fake meeting was asked for.
        expect(outside).toEqual([]);
      } finally {
        await run.leave('operator');
        await joiner.dispose();
        await context?.close().catch(() => {});
      }
    });
  }
});
