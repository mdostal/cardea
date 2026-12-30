// PANT-4301: made-up rooms, each with what it must do there, written down before the first run. The sound goes through
// the real ears of the Meet way in, the looks through the real monitor, and the runner takes the steps. Noise, music,
// breaks and quiet are not deafness; the captions being gone, or people talking on without a word written, are.
import { describe, expect, it } from 'vitest';
import { meetingEars } from '../../src/adapters/channel/meet-browser/ears.js';
import type { MeetingHearingSample, StreamingStt } from '../../src/contracts/meeting.js';
import { createMeetingBehaviour } from '../../src/meetings/behaviour/behaviour.js';
import { MEETING_AUDIO_GAVE_UP_START, MEETING_AUDIO_REJOIN_LINE } from '../../src/meetings/behaviour/lines.js';
import type { DeafNews } from '../../src/meetings/runner.js';
import { type ScriptedTextMedia, scriptedJoiner } from '../support/scripted-joiner.js';
import { ANSWERS_FOR, LINK_TARGET, MEETING_ID, meetingClock, meetingRig, NAME, settle } from './rig.js';

const FRAME_MS = 512 / 24;
const LOUD = Buffer.from(new Int16Array(512).fill(1400).buffer).toString('base64');

/** What there is at a time of the room, in ms since it came in; `stay` counts its stays from 1. */
type When = (ms: number, stay: number) => boolean;
const always: When = () => true;
/** `on` ms in every `every` ms. */
const now =
  (on: number, every: number): When =>
  (ms) =>
    ms % every < on;
const until =
  (end: number, when: When = always): When =>
  (ms, stay) =>
    ms < end && when(ms, stay);
/** People talking: with the pauses of speech. */
const TALK = now(2_100, 3_000);

interface Room {
  runs?: boolean;
  minutes?: number;
  people?: number;
  sound?: When;
  /** The page shows somebody speaking. */
  tile?: When;
  /** The captions are gone. */
  gone?: When;
  /** Somebody's words are written. */
  words?: When;
  /** The recogniser listens too. */
  recogniser?: boolean;
  soundKept?: boolean;
}
type Outcome = 'nothing' | 'banner' | 'told' | 'told, out and in once' | 'maybe' | 'rejoins and goes on' | 'gives up';

/** What each outcome is: the banner, what the owner is told, how often it joined, and which lines it says. */
const MEANS: Record<Outcome, { banner: boolean; told: DeafNews['kind'][]; joins: number; lines: number }> = {
  nothing: { banner: false, told: [], joins: 1, lines: 0 },
  banner: { banner: true, told: [], joins: 1, lines: 0 },
  maybe: { banner: false, told: ['no_words'], joins: 1, lines: 0 },
  told: { banner: true, told: ['cannot_hear'], joins: 1, lines: 0 },
  'told, out and in once': { banner: true, told: ['cannot_hear'], joins: 2, lines: 0 },
  'rejoins and goes on': { banner: true, told: [], joins: 2, lines: 1 },
  'gives up': { banner: true, told: ['gave_up'], joins: 3, lines: 3 },
};

const once: When = (_ms, stay) => stay === 1;
const ROOMS: readonly (readonly [name: string, room: Room, expected: Outcome])[] = [
  // Quiet.
  ['nobody says a word for nine minutes, listening', {}, 'nothing'],
  ['nobody says a word for nine minutes, running it', { runs: true }, 'nothing'],
  ['three people and not one word for twelve minutes', { minutes: 12, people: 3 }, 'maybe'],
  ['one other person and not one word for twelve minutes', { minutes: 12, people: 1 }, 'nothing'],
  ['somebody talks while muted: no sound, nothing shown', { runs: true, people: 2 }, 'nothing'],
  // Noise.
  ['a second of noise every half minute, listening', { sound: now(1_000, 30_000) }, 'nothing'],
  ['a second of noise every half minute, running it', { runs: true, sound: now(1_000, 30_000) }, 'nothing'],
  ['a tile lit one second in thirty', { runs: true, tile: now(1_000, 30_000) }, 'nothing'],
  ['typing for nine minutes', { runs: true, sound: now(40, 200) }, 'nothing'],
  ['typing while the captions are gone and the recogniser works', { sound: now(40, 200), gone: always }, 'nothing'],
  ['laughter, four seconds in twenty', { runs: true, sound: now(4_000, 20_000), tile: now(4_000, 20_000) }, 'nothing'],
  ['a cough every ten seconds', { runs: true, sound: now(500, 10_000), tile: now(500, 10_000) }, 'nothing'],
  ['fifteen seconds of applause', { sound: until(15_000), tile: until(15_000) }, 'nothing'],
  ['a break with cups and chairs', { runs: true, sound: now(1_000, 8_000), tile: now(1_000, 8_000) }, 'nothing'],
  ['a vacuum cleaner for five minutes, nobody shown speaking', { runs: true, sound: until(300_000) }, 'banner'],
  // Music.
  ['music for five minutes, listening', { sound: until(300_000) }, 'banner'],
  ['music for five minutes, running it', { runs: true, sound: until(300_000) }, 'banner'],
  ['music, and then people who are heard', { sound: until(180_000), words: (ms) => ms > 200_000 }, 'banner'],
  [
    'music that lights a tile, its sound being kept',
    { runs: true, sound: always, tile: always, soundKept: true },
    'told',
  ],
  // Cannot be told from a talker whose words are lost.
  ['music that lights a tile, running it', { runs: true, sound: always, tile: always }, 'gives up'],
  ['a video that is captioned', { sound: always, tile: always, words: TALK }, 'nothing'],
  // Its own voice.
  [
    'its own voice comes back from a speaker',
    { runs: true, sound: now(8_000, 60_000), tile: now(8_000, 60_000) },
    'nothing',
  ],
  // Talk.
  ['an ordinary conversation, listening', { sound: TALK, tile: TALK, words: TALK }, 'nothing'],
  ['an ordinary conversation, running it', { runs: true, sound: TALK, tile: TALK, words: TALK }, 'nothing'],
  ['another language, written down as it can', { sound: TALK, tile: TALK, words: now(1_000, 12_000) }, 'nothing'],
  ['another language nobody writes, nobody shown speaking', { runs: true, sound: always }, 'banner'],
  ['another language nobody writes, shown speaking', { sound: TALK, tile: TALK }, 'told, out and in once'],
  ['half a minute unheard, then quiet, listening', { sound: until(30_000), tile: until(30_000) }, 'banner'],
  ['a minute unheard, then quiet, running it', { runs: true, sound: until(60_000), tile: until(60_000) }, 'banner'],
  // The captions are gone.
  [
    'the captions are away for ten seconds',
    { recogniser: false, gone: until(10_000), tile: TALK, words: (ms) => ms > 10_000 && TALK(ms, 1) },
    'nothing',
  ],
  ['the captions are away for a minute, running it', { runs: true, recogniser: false, gone: until(60_000) }, 'banner'],
  ['the captions are gone and the recogniser writes', { gone: always, sound: TALK, words: TALK }, 'nothing'],
  ['the captions are gone, the recogniser works, all quiet', { gone: always }, 'nothing'],
  // Really deaf.
  [
    'the captions are gone for good, listening',
    { recogniser: false, gone: always, tile: TALK },
    'told, out and in once',
  ],
  [
    'the captions are gone for good, the sound kept',
    { recogniser: false, gone: always, tile: TALK, soundKept: true },
    'told',
  ],
  [
    'the captions are gone until it comes back, running it',
    { runs: true, recogniser: false, gone: once, tile: TALK, words: (_ms, stay) => stay > 1 },
    'rejoins and goes on',
  ],
  [
    'the captions are gone for good, running it',
    { runs: true, recogniser: false, gone: always, tile: TALK },
    'gives up',
  ],
  ['people talk on and the captions stay empty, listening', { recogniser: false, tile: TALK }, 'told, out and in once'],
  ['people talk on and the captions stay empty, running it', { runs: true, recogniser: false, tile: TALK }, 'gives up'],
  [
    'captions gone and the recogniser finds no word in the talk',
    { gone: always, sound: TALK },
    'told, out and in once',
  ],
];

async function play(room: Room) {
  const joiner = scriptedJoiner({ id: 'channel.meeting-a' });
  const clock = meetingClock();
  const news: DeafNews[] = [];
  let look: (sample: MeetingHearingSample) => void = () => {};
  let ears: ReturnType<typeof meetingEars> | undefined;
  let cameIn = 0;
  let write: ((text: string) => void) | undefined;
  joiner.textExtras = (media) => {
    cameIn = clock.now();
    write = undefined;
    let report: Parameters<NonNullable<ScriptedTextMedia['listen']>>[1] = () => {};
    const stay = meetingEars(
      clock,
      (line) => media.hear(line.text, 'Riley'),
      () => {},
      (metric) => report(metric),
      () => {},
    );
    ears = stay;
    return {
      onHearing: (cb) => {
        look = cb;
      },
      onRoster: (cb) => cb(['Riley', 'Sam'], true),
      listen: (_may, tell) => {
        report = tell;
        if (room.recogniser === false) return;
        const stt: StreamingStt = (onFinal) => {
          write = (text) => onFinal(text);
          return { push() {}, close() {} };
        };
        stay.start(stt);
      },
    };
  };
  const rig = meetingRig([{ id: joiner.id, joiner }], {
    clock,
    onDeaf: (one) => void news.push(one),
    holdsQuiet: () => true,
    maxMinutes: () => 240,
    soundKept: () => room.soundKept === true,
  });
  const behaviour = createMeetingBehaviour({
    names: { receptionistName: NAME, answersFor: ANSWERS_FOR },
    clock,
    listen: 'conversation',
    stance: room.runs ? 'host' : 'notes',
    deafNoticeMs: 90_000,
  });
  const run = rig.runner.start({
    meetingId: MEETING_ID,
    source: { eventUid: 'evt-room' },
    target: LINK_TARGET,
    behaviour,
  });
  const states = () => rig.events.map(({ data }) => data.state);
  await expect.poll(states).toContain('in_meeting');
  await settle();
  const media = () => joiner.media.at(-1) as ScriptedTextMedia;
  const spoken = () => joiner.media.flatMap((one) => (one as ScriptedTextMedia).spoken);
  const before = spoken().length;
  const at = (when: When | undefined) => when?.(clock.now() - cameIn, joiner.joinCalls) === true;
  let counted = 0;
  let framed = clock.now();
  const seconds = (room.minutes ?? 9) * 60;
  for (let s = 0; s < seconds && states().at(-1) !== 'left'; s += 1) {
    if (counted !== joiner.joinCalls) {
      counted = joiner.joinCalls;
      media().people(room.people ?? 2);
    }
    for (let i = 0; i < 5; i += 1) {
      clock.elapse(200);
      for (; framed + FRAME_MS <= clock.now(); framed += FRAME_MS) {
        if (room.sound?.(framed - cameIn, joiner.joinCalls)) ears?.frame({ id: 1, at: framed, audio: LOUD });
      }
      const gone = at(room.gone);
      const written = at(room.words);
      // The recogniser hears the same words, whether or not the captions are there.
      if (written && i === 0) write?.('We go on with the plan.');
      const sample = { captionsOn: !gone, othersSpeaking: at(room.tile), othersCaptioned: written && !gone };
      look(ears?.look(sample) ?? sample);
    }
    await settle(3);
  }
  // The scripted conversation answers every turn; what is counted is what it says by itself.
  const lines = spoken()
    .slice(before)
    .filter((line) => line !== 'Noted.');
  const got = {
    banner: states().includes('hearing_lost'),
    told: news.map(({ kind }) => kind),
    joins: joiner.joinCalls,
    lines: lines.filter((line) => line === MEETING_AUDIO_REJOIN_LINE || line.includes(MEETING_AUDIO_GAVE_UP_START))
      .length,
    heardIn: lines,
  };
  if (states().at(-1) !== 'left') await run.leave('operator');
  return got;
}

describe('made-up rooms (PANT-4301)', () => {
  it('are enough of them', () => expect(ROOMS.length).toBeGreaterThanOrEqual(30));
  for (const [name, room, expected] of ROOMS) {
    it(`${name}: ${expected}`, async () => {
      const { heardIn, ...got } = await play(room);
      expect(got).toEqual(MEANS[expected]);
      // Only listening, not one word, whatever happens.
      if (!room.runs) expect(heardIn).toEqual([]);
    }, 30_000);
  }
});
