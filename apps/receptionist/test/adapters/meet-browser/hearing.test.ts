// PANT-2804: hearing health in Google Meet, end to end. Synthetic DOM fixtures of a meeting stand in for
// recorded pages (the PANT-2802 recordings replace them when imported) and drive the page function, the
// Meet adapter and the real meeting runner:
// - captions off, or showing only the receptionist's own lines while somebody else is shown speaking,
//   for the set time: a `hearing_lost` event on the operator stream, one notice to the owner, not a word in the
//   room (PANT-4301), and no silent leave while somebody is talking;
// - words coming through again: `hearing_restored`;
// - the receptionist's own line played with a pronunciation hint and captioned under somebody else's
//   name: never a turn.
// Invented names only.
import { readFileSync } from 'node:fs';
import type { TtsAdapter } from '@cardea/conversation';
import { Window } from 'happy-dom';
import type { BrowserContext } from 'playwright-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { googleMeet, UNSEEN_MS } from '../../../src/adapters/channel/meet-browser/google-meet.js';
import { createMeetBrowserJoiner } from '../../../src/adapters/channel/meet-browser/joiner.js';
import { snapshot } from '../../../src/adapters/channel/meet-browser/meet-page.js';
import { readRooms } from '../../../src/adapters/channel/meet-browser/rooms.js';
import { createEchoGuard, echoMisses, wordEdits } from '../../../src/adapters/channel/meet-browser/speech.js';
import { MEETING_STATE_SCHEMAS } from '../../../src/events/types.js';
import { createHearingMonitor, HEARING_LOST_MS } from '../../../src/meetings/hearing.js';
import { EXPECTING_SILENCE_LINE } from '../../../src/meetings/welcome.js';
import { wrapTtsWithPronunciations } from '../../../src/speech/pronunciation.js';
import { MEETING_ID, meetingClock, meetingRig, settle } from '../../meetings/rig.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/hearing-${name}.html`, import.meta.url), 'utf8');
const OWN_LINES = fixture('own-lines');
const CAPTIONS_OFF = fixture('captions-off');
const HEARD = fixture('heard');
const ECHO = fixture('echo');
const QUIET = fixture('quiet');
const link = 'https://meet.google.com/abc-defg-hij';
const target = { platform: 'google_meet' as const, link, displayName: 'Example Desk' };

afterEach(() => vi.unstubAllGlobals());

/** The browser joiner over a fixture tab, through the real meeting runner. */
function meeting(
  opts: { pronunciations?: Record<string, string>; hearingLostSeconds?: number; camera?: { sending: boolean } } = {},
) {
  const win = new Window({ url: link });
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('location', win.location);
  vi.stubGlobal('window', win);
  const pressed: string[] = [];
  const label = (el: { getAttribute(n: string): string | null; textContent: string | null }) =>
    (el.getAttribute('aria-label') ?? el.textContent ?? '').trim();
  const show = (html: string) => {
    win.document.body.innerHTML = html;
  };
  show(QUIET);
  /** What was written to be said, and what the voice was asked to say (after any pronunciation hint). */
  const written: string[] = [];
  const voiced: string[] = [];
  const raw: TtsAdapter = {
    id: 'fake',
    formats: ['wav'],
    maxChars: 4000,
    async speak({ text }) {
      voiced.push(text);
      return { audio: Buffer.from(text), format: 'wav' };
    },
  };
  const hinted = opts.pronunciations === undefined ? raw : wrapTtsWithPronunciations(raw, opts.pronunciations);
  const voice: TtsAdapter = {
    ...hinted,
    speak(req) {
      written.push(req.text);
      return hinted.speak(req);
    },
  };
  const buttons = () => Array.from(win.document.querySelectorAll('button'));
  const locator = (name: RegExp) => ({
    first() {
      return this;
    },
    or() {
      return this;
    },
    async isVisible() {
      return buttons().some((b) => name.test(label(b)));
    },
    async click() {
      const button = buttons().find((b) => name.test(label(b)));
      pressed.push(button ? label(button) : String(name));
    },
    async fill() {},
    async innerText() {
      return 'Join now';
    },
    async waitFor() {},
  });
  const hidden = { ...locator(/^$/), isVisible: async () => false };
  const page = {
    getByRole: (role: string, o: { name: RegExp }) => (role === 'button' ? locator(o.name) : hidden),
    getByText: () => hidden,
    addInitScript: vi.fn(),
    goto: vi.fn(),
    url: () => link,
    async evaluate(fn: unknown, arg?: unknown) {
      if (fn === readRooms) return readRooms(arg as string);
      if (fn === snapshot) return snapshot();
      return true;
    },
  };
  const close = vi.fn(async () => {});
  const open = vi.fn(async () => ({ close, newPage: async () => page }) as unknown as BrowserContext);
  const clock = meetingClock();
  const { camera } = opts;
  if (camera) Object.assign(win, { cardeaCamera: { sending: () => camera.sending } });
  const meet = googleMeet('/desk', async () => voice, clock, open, {
    ...(camera ? { resolveCamera: () => ({ background: '#111827', states: {} }) } : {}),
  });
  const joiner = createMeetBrowserJoiner({ botUrl: 'http://127.0.0.1:8765', clock, meet });
  const news: string[] = [];
  const rig = meetingRig([{ id: 'channel.meet-browser', joiner }], {
    clock,
    rejoinSeconds: 0,
    onDeaf: (one) => void news.push(one.kind),
    ...(opts.hearingLostSeconds === undefined ? {} : { hearingLostSeconds: opts.hearingLostSeconds }),
  });
  const run = rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'example' }, target });
  const pass = async (ms: number) => {
    for (let n = 0; n < ms / 200; n++) {
      clock.elapse(200);
      await settle(10);
    }
  };
  const states = () => rig.events.map((event) => event.data.state);
  const hearing = () =>
    rig.events
      .filter((event) => event.data.state === 'hearing_lost' || event.data.state === 'hearing_restored')
      .map((event) => [event.data.state, event.data.reason]);
  const turns = () => rig.fake.conversations.flatMap((c) => c.turns.map((turn) => turn.parts));
  return { win, show, pressed, written, voiced, rig, run, joiner, pass, states, hearing, turns, news };
}

type Meeting = ReturnType<typeof meeting>;

async function finish(m: Meeting) {
  if (m.states().at(-1) !== 'left') await m.run.leave('operator');
  await m.joiner.dispose();
  for (const event of m.rig.events) expect(MEETING_STATE_SCHEMAS.data.safeParse(event.data).success).toBe(true);
  await m.win.happyDOM.close();
}

describe('PANT-4774 the others cannot see its picture', () => {
  it('tells the owner after 15 seconds, presses the camera button, and says when it is back', async () => {
    const camera = { sending: false };
    const m = meeting({ camera });
    const told = () => m.states().filter((state) => state.startsWith('camera_'));
    try {
      await settle();
      m.show(`${QUIET}<button aria-label="Turn on camera"></button>`);
      await m.pass(UNSEEN_MS - 2000);
      // Meet takes a moment for the camera: nothing is said, and it is turned on again meanwhile.
      expect(told()).toEqual([]);
      expect(m.pressed).toContain('Turn on camera');
      await m.pass(4000);
      expect(told()).toEqual(['camera_lost']);
      // Told on top of the meeting's state, and not a word in the room.
      expect(m.rig.store.latest(MEETING_ID)?.state).toBe('in_meeting');
      expect(m.written).toHaveLength(1);
      await m.pass(30_000);
      expect(told()).toEqual(['camera_lost']);
      camera.sending = true;
      await m.pass(1000);
      expect(told()).toEqual(['camera_lost', 'camera_restored']);
    } finally {
      await finish(m);
    }
  });

  it('says nothing of a camera it never had', async () => {
    const m = meeting();
    try {
      await m.pass(UNSEEN_MS + 5000);
      expect(m.states().filter((state) => state.startsWith('camera_'))).toEqual([]);
    } finally {
      await finish(m);
    }
  });
});

describe('PANT-2804 the receptionist cannot hear the meeting', () => {
  it('captions show only its own lines while somebody is shown speaking: tells the owner once, says nothing in the room, and stays', async () => {
    const m = meeting();
    try {
      await settle();
      await m.pass(2000);
      expect(m.states()).toEqual(['joining', 'in_meeting']);
      const opening = m.written[0];
      expect(opening).toMatch(/Hello, this is /);

      m.show(OWN_LINES);
      await m.pass(HEARING_LOST_MS - 2000);
      expect(m.hearing()).toEqual([]);
      await m.pass(3000);
      expect(m.hearing()).toEqual([['hearing_lost', 'speech_not_captioned']]);
      // The meeting carries on: deafness is told, not a state of its own the meeting is stuck in.
      expect(m.rig.store.latest(MEETING_ID)?.state).toBe('in_meeting');
      await m.pass(16_000);
      expect(m.news).toEqual(['cannot_hear']);
      // Nothing about hearing is said in the room: only the welcome's own lines, the question to the room going
      // unanswered for 30 seconds (PANT-4924).
      expect(m.written.slice(1)).toEqual([EXPECTING_SILENCE_LINE, expect.stringMatching(/help/)]);
      // Its own lines on the captions are never turns.
      expect(m.turns()).toEqual([]);

      // Words come through again.
      m.show(HEARD);
      await m.pass(2000);
      expect(m.hearing()).toEqual([
        ['hearing_lost', 'speech_not_captioned'],
        ['hearing_restored', undefined],
      ]);
      expect(m.turns()).toEqual([[{ type: 'text', text: 'Hi, can you hear me now?', origin: 'party' }]]);

      const said = m.written.length;
      // Deaf again a moment later: the live page says it again, nobody is told twice.
      m.show(OWN_LINES);
      await m.pass(HEARING_LOST_MS + 1000);
      expect(m.hearing().map(([state]) => state)).toEqual(['hearing_lost', 'hearing_restored', 'hearing_lost']);
      expect(m.written).toHaveLength(said);

      // Somebody is talking all along: not a silent meeting, it does not leave after five minutes.
      await m.pass(6 * 60_000);
      expect(m.states()).not.toContain('left');
      expect(m.news).toEqual(['cannot_hear']);
      // Once the meeting is really quiet it leaves as before.
      m.show(QUIET);
      await m.pass(5 * 60_000 + 2000);
      await settle();
      expect(m.rig.events.at(-1)?.data).toMatchObject({ state: 'left', reason: 'silent' });

      const out = JSON.stringify([m.rig.events, m.rig.logs]);
      expect(out).not.toContain('can you hear me');
      expect(out).not.toContain('Visitor');
    } finally {
      await finish(m);
    }
  }, 60_000);

  it('captions turned off: tells the operator, turns them on again, and hears again once they are back', async () => {
    const m = meeting({ hearingLostSeconds: 10 });
    try {
      await settle();
      await m.pass(2000);
      m.show(CAPTIONS_OFF);
      await m.pass(9000);
      expect(m.hearing()).toEqual([]);
      // It tried to turn them on again without waiting to be told.
      expect(m.pressed).toContain('Turn on captions');
      await m.pass(2000);
      expect(m.hearing()).toEqual([['hearing_lost', 'captions_off']]);
      await m.pass(1000);
      expect(m.written).toHaveLength(1);

      m.show(HEARD);
      await m.pass(400);
      expect(m.hearing()).toEqual([
        ['hearing_lost', 'captions_off'],
        ['hearing_restored', undefined],
      ]);
    } finally {
      await finish(m);
    }
  }, 30_000);

  it('a quiet meeting with captions on is not deafness', async () => {
    const m = meeting({ hearingLostSeconds: 5 });
    try {
      await settle();
      await m.pass(30_000);
      expect(m.hearing()).toEqual([]);
      expect(m.written).toHaveLength(1);
      expect(m.news).toEqual([]);
    } finally {
      await finish(m);
    }
  });
});

describe('PANT-2804 its own line said with a pronunciation hint', () => {
  it('captioned under somebody else’s name, is never a turn and never counts as hearing', async () => {
    const m = meeting({ pronunciations: { 'Example Desk': 'Eggs Ample Desk' } });
    try {
      await settle();
      await m.pass(1000);
      // The voice said the hinted words; the room's captions wrote down what they heard.
      expect(m.voiced[0]).toContain('Eggs Ample Desk');
      expect(m.written[0]).toContain('Example Desk');
      m.show(ECHO);
      await m.pass(5000);
      expect(m.turns()).toEqual([]);
    } finally {
      await finish(m);
    }
  });

  it('the guard: a respelled name is an echo, a different sentence or a short reply is not', () => {
    let now = 0;
    const guard = createEchoGuard(() => now);
    const end = guard.begin('Hello, this is Example Desk, an AI assistant answering for Example Studio.');
    end();
    now += 1000;
    expect(guard.isEcho('Hello this is eggs ample desk an AI assistant answering for example studio.')).toBe(true);
    expect(guard.isEcho('answering for example studio')).toBe(true);
    expect(guard.isEcho('Is anyone from the studio here today please?')).toBe(false);
    expect(guard.isEcho('Can we book a time next week with the studio?')).toBe(false);
    expect(guard.isEcho('yes')).toBe(false);
    // A long line holds most common words; a short request made of them is still not its echo.
    const long = guard.begin(
      'I keep notes of the conversation, say stop recording at any time. I am here to find out what the meeting is about and pass it on. Who would you like to talk to?',
    );
    expect(guard.isEcho('Example Desk, I would like to book a time.')).toBe(false);
    long();
    now += 20_000;
    expect(guard.isEcho('Hello this is eggs ample desk an AI assistant answering for example studio.')).toBe(false);
    expect(echoMisses(5)).toBe(0);
    expect(echoMisses(12)).toBe(3);
    expect(wordEdits(['eggs', 'ample', 'desk'], ['this', 'is', 'example', 'desk', 'an'])).toBe(2);
    expect(wordEdits(['is', 'example'], ['this', 'is', 'example', 'desk'])).toBe(0);
  });
});

describe('PANT-2804 the hearing monitor', () => {
  const look = (captionsOn: boolean, othersSpeaking: boolean, othersCaptioned = false) => ({
    captionsOn,
    othersSpeaking,
    othersCaptioned,
  });

  it('counts only time somebody is shown speaking unheard, and a stalled look counts little', () => {
    let now = 0;
    const monitor = createHearingMonitor({ now: () => now, lostAfterMs: 10_000 });
    for (let s = 0; s < 9; s++) {
      expect(monitor.sample(look(true, true))).toBeUndefined();
      now += 1000;
    }
    // Words still coming through in a long speech: heard.
    expect(monitor.sample(look(true, true, true))).toBeUndefined();
    now += 60_000;
    // One look after a minute's stall counts as two seconds, not a minute.
    expect(monitor.sample(look(true, true))).toBeUndefined();
    for (let s = 0; s < 8; s++) {
      now += 1000;
      monitor.sample(look(true, true));
    }
    expect(monitor.deaf()).toBe(true);
    expect(monitor.heard()).toEqual({ kind: 'restored' });
    expect(monitor.heard()).toBeUndefined();
  });

  it('a noise now and then never adds up to unheard speech (PANT-4301)', () => {
    let now = 0;
    const monitor = createHearingMonitor({ now: () => now });
    for (let n = 0; n < 60; n++) {
      monitor.sample(look(true, false));
      now += 1000;
      expect(monitor.sample(look(true, true))).toBeUndefined();
      for (let s = 0; s < 62; s++) {
        now += 1000;
        expect(monitor.sample(look(true, false))).toBeUndefined();
      }
    }
  });

  it('captions off is deaf whoever speaks; words heard while they are off do not restore it', () => {
    let now = 0;
    const monitor = createHearingMonitor({ now: () => now, lostAfterMs: 5000 });
    monitor.sample(look(false, false));
    now = 5000;
    expect(monitor.sample(look(false, false))).toEqual({ kind: 'lost', cause: 'captions_off', since: 0 });
    expect(monitor.heard()).toBeUndefined();
    now = 6000;
    expect(monitor.sample(look(true, false))).toEqual({ kind: 'restored' });
    monitor.sample(look(false, false));
    monitor.reset();
    now = 20_000;
    expect(monitor.sample(look(false, false))).toBeUndefined();
    expect(monitor.deaf()).toBe(false);
  });
});
