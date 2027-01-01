// PANT-4526: one short line to begin with. Listening, it says who it is and that it takes notes, and nothing else; and
// nobody hears that twice because the operator's own opening line says it already. Invented names and lines.
import { afterEach, describe, expect, it } from 'vitest';
import {
  listeningOpening,
  MEETING_AUDIO_LINE,
  type MeetingNames,
  meetingAnnouncement,
  meetingOpening,
  SHORT_OPENING_MS,
  SPEECH_MS_PER_CHAR,
} from '../../src/meetings/behaviour/lines.js';
import { noticeIn } from '../../src/meetings/behaviour/opening-notice.js';
import { type BehaviourHome, behaviourHome, NOTES_ONLY } from './behaviour-rig.js';

const COMPANY = 'Example Studio';
const NAMES: MeetingNames = { receptionistName: 'Robin', answersFor: COMPANY };
const SOUND = { notes: true, audio: true };
const NOTICE = 'I take notes. Say "stop recording" and I stop.';
const WHOLE = 'Hello, I am Robin. I take notes for the studio; say "stop recording" and I stop.';
const times = (text: string, part: RegExp) => [...text.matchAll(new RegExp(part, 'gi'))].length;

describe('does the line say already that notes are taken, and how to stop that', () => {
  it.each([
    WHOLE,
    "Hello, I am Robin. I take notes for the studio; say 'stop recording' and I stop.",
    'Robin here. I am taking notes today. Just say “stop recording” at any time and I will.',
    'Hi, this is Robin and I will take the notes. Tell me to stop recording if you do not want that.',
    'Robin takes no part. I keep minutes of the meeting, say stop recording and I stop.',
  ])('yes: %s', (line) => {
    expect(noticeIn(line, ['Robin', COMPANY])).toBeDefined();
  });

  it.each([
    'Hello, I am Robin, and I love taking notes.',
    'Hello, I am Robin. I love taking notes! Say "stop recording" and I stop.',
    'Hello, I am Robin. I take notes for the studio.',
    'Hello, I am Robin. Say "stop recording" and I stop.',
    'Hello, I am Robin. I take notes if you like; say "stop recording" and I stop.',
    'Hello, I am Robin. I do not take notes; say "stop recording" anyway.',
    'Hello, I am Robin. Shall I take notes? Say "stop recording" and I stop.',
    'Hello, I am Robin. I take notes. Say "stop" and I stop.',
    'Hello, I am Robin. I take notes. Say "cheese" and I smile.',
    'Hello, I am Robin. Avery takes notes; say "stop recording" and they stop.',
    'Hello, I am Robin. I take notes sometimes; say "stop recording" and I stop.',
  ])('no, or in doubt: %s', (line) => {
    expect(noticeIn(line, ['Robin', COMPANY])).toBeUndefined();
  });
});

describe('only listening, it is one line', () => {
  const LONG = 'The Example Studio for Hand Painted Signs, Garden Gates and Fences';
  const openings: [string, MeetingNames][] = [
    ['none of its own', NAMES],
    ['no name but the company', { receptionistName: COMPANY, answersFor: COMPANY }],
    ['a joke and a question', { ...NAMES, openingLine: 'Hey, I am {name}! I brought snacks. Who do we have here?' }],
    [
      'a question before the name',
      { ...NAMES, openingLine: 'How is everybody today? I am {name} from {answers_for}.' },
    ],
    ['nobody named in it', { ...NAMES, openingLine: 'Welcome in. What are we doing today?' }],
    [
      'a very long one',
      { ...NAMES, openingLine: `${'Welcome to this meeting, dear friends of the gate, '.repeat(4)}I am {name}.` },
    ],
    [
      'a picked greeting',
      { ...NAMES, openingLine: 'Hi, {name} here.', greeting: { extra: 'I like rain.', question: 'Who is there?' } },
    ],
    ['a purpose and a title', { ...NAMES, about: { title: 'Gate review', purpose: 'I am here to help.' } }],
    ['a long company name', { receptionistName: LONG, answersFor: LONG }],
    ['its own notice in it', { ...NAMES, openingLine: `${WHOLE} Shall we?` }],
  ];
  for (const [kind, kept] of [
    ['notes', NOTES_ONLY],
    ['sound', SOUND],
  ] as const)
    it.each(openings)(`${kind}: %s`, (_what, names) => {
      for (const line of [listeningOpening(names, kept), meetingOpening(names, kept, true, 'notes')]) {
        expect(line).not.toMatch(/[?]|snacks|rain|help/);
        expect(line.length * SPEECH_MS_PER_CHAR, line).toBeLessThan(SHORT_OPENING_MS);
        expect(times(line, /notes/), line).toBe(1);
        expect(times(line, /stop recording/), line).toBe(1);
        if (kept.audio) expect(line).toContain(MEETING_AUDIO_LINE);
      }
    });

  it('its own words where they do, else the usual ones', () => {
    expect(listeningOpening({ ...NAMES, openingLine: `${WHOLE} Shall we?` }, NOTES_ONLY)).toBe(WHOLE);
    expect(listeningOpening({ ...NAMES, openingLine: 'Hey, I am {name}! Who is here?' }, NOTES_ONLY)).toBe(
      `Hey, I am Robin! ${NOTICE}`,
    );
    expect(listeningOpening(NAMES, NOTES_ONLY)).toBe(`Hello, this is Robin with ${COMPANY}. ${NOTICE}`);
  });
});

describe('in no stance the notice is said twice', () => {
  const own = { ...NAMES, openingLine: WHOLE };
  it.each(['host', 'meeting', 'screen', 'notes'] as const)('%s', (stance) => {
    const line = meetingOpening(own, NOTES_ONLY, true, stance);
    expect([times(line, /notes/), times(line, /stop recording/)], line).toEqual([1, 1]);
  });

  it('also where the picked greeting says it after the hello', () => {
    const extra = 'I take notes for the studio; say "stop recording" and I stop.';
    const line = meetingOpening(
      { ...NAMES, openingLine: 'Hi, I am Robin.', greeting: { extra } },
      NOTES_ONLY,
      true,
      'host',
    );
    expect([times(line, /notes/), times(line, /stop recording/)], line).toEqual([1, 1]);
  });

  it('recorded sound is said all the same, in its own words', () => {
    const line = meetingOpening(own, SOUND, true, 'meeting');
    expect(line).toContain('The audio of this meeting is being recorded as well.');
    expect(times(line, /I take notes/)).toBe(1);
  });

  it('a line that only sounds like it gets the full notice', () => {
    const loves = { ...NAMES, openingLine: 'Hello, I am Robin, and I love taking notes.' };
    expect(meetingAnnouncement(loves, NOTES_ONLY)).toBe(`Hello, I am Robin, and I love taking notes. ${NOTICE}`);
    expect(meetingAnnouncement(loves, SOUND)).toContain(MEETING_AUDIO_LINE);
  });
});

describe('in a meeting', () => {
  let h: BehaviourHome | undefined;
  afterEach(async () => {
    await h?.close();
    h = undefined;
  });

  it('listening, with a joke and a question as its opening line: one line; and once more for whoever comes later', async () => {
    h = await behaviourHome({
      settings: {
        'meetings.stance': 'notes',
        'meetings.opening_line': 'Hey, I am from {answers_for}! I brought snacks. Who do we have here?',
      },
    });
    await h.arrive();
    const line = `Hey, I am from ${COMPANY}! ${NOTICE}`;
    expect(h.spoken()).toEqual([line]);
    await h.say('So, the garden.', 'Riley Example');
    await h.pass(30_000);
    h.media().signal('participant_joined');
    await h.pass(15_000);
    expect(h.spoken()).toEqual([line, line]);
    await h.pass(10 * 60_000);
    expect(h.spoken()).toEqual([line, line]);
  });

  it('taking part, its own line with the notice in it is said as it is; whoever comes later hears it once', async () => {
    const own = `Hello from ${COMPANY}. I take notes for the studio; say "stop recording" and I stop.`;
    h = await behaviourHome({ settings: { 'meetings.stance': 'meeting', 'meetings.opening_line': own } });
    await h.arrive();
    expect(times(h.spoken().join(' '), /stop recording/)).toBe(1);
    expect(h.spoken()[0]).toContain(own);
    await h.pass(30_000);
    const before = h.spoken().length;
    h.media().signal('participant_joined');
    await h.pass(15_000);
    expect(times(h.spoken().slice(before).join(' '), /stop recording/)).toBe(1);
  });
});
