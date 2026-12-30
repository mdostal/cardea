// Google Meet's own transcript (PANT-4313, s45-meet-after), against a fake Google only.
import { expect, it } from 'vitest';
import { meetingCode } from '../../../src/adapters/meeting-transcript/google-meet/index.js';
import { ownTime, type RoomEntry } from '../../../src/meetings/transcripts/own.js';
import { type FakeMeet, fakeMeet, json, meetTranscripts, refusal } from '../../support/fake-google-meet.js';

const MINUTE = 60_000;
const START = Date.parse('2027-03-02T12:00:00.000Z');
const END = START + 30 * MINUTE;
const CODE = 'aaa-bbbb-ccc';
const LINK = `https://meet.google.com/${CODE}`;
const signal = new AbortController().signal;
const own = (others: RoomEntry[] = [], since?: number) =>
  ownTime({ byHand: false, startsAt: START, endsAt: END, overAt: END, wentOn: since === undefined, since }, others);
const find = (meet: FakeMeet, more: Parameters<typeof meetTranscripts>[1] = {}, mine = own()) =>
  meetTranscripts(meet, more).find({ platform: 'google_meet', link: LINK, own: mine, signal });
const line = (at: number, text: string, speaker = 'Dana Example') => ({ at, text, speaker });

it('takes the conference at the time of the meeting, and a second one people opened during it', async () => {
  const meet = fakeMeet();
  meet.hold({ code: CODE, from: START - 60 * MINUTE, to: START + 2 * MINUTE, lines: [line(START, 'The one before.')] });
  meet.hold({ code: CODE, from: START - 3 * MINUTE, to: START + 20 * MINUTE, lines: [line(START, 'Ours.')] });
  meet.hold({ code: CODE, from: START + 22 * MINUTE, to: END, lines: [line(START + 23 * MINUTE, 'Back again.')] });
  meet.hold({ code: CODE, from: END + MINUTE, to: END + 9 * MINUTE, lines: [line(END + MINUTE, 'The one after.')] });
  const answer = await find(meet);
  if (answer.kind !== 'found') throw new Error(JSON.stringify(answer));
  expect(answer.transcripts.flatMap(({ lines }) => lines.map(({ text }) => text)).sort()).toEqual([
    'Back again.',
    'Ours.',
  ]);
});

const texts = (answer: Awaited<ReturnType<typeof find>>) =>
  answer.kind === 'found' ? answer.transcripts.flatMap(({ lines }) => lines.map(({ text }) => text)) : answer;

it('Cardea was in the room: that shows that it took place, and what was said before it came is not taken', async () => {
  const meet = fakeMeet();
  const lines = [line(START + MINUTE, 'Theirs, or ours.'), line(START + 9 * MINUTE, 'Ours.')];
  meet.hold({ code: CODE, from: START - 60 * MINUTE, to: END, lines });
  expect(await find(meet)).toEqual({ kind: 'not_there', reason: 'not_held' });
  expect(texts(await find(meet, {}, own([], START + 8 * MINUTE)))).toEqual(['Ours.']);
});

it('sent in by hand: what is on in the room then, from then on, and not what the room is used for later', async () => {
  const meet = fakeMeet();
  meet.hold({
    code: CODE,
    from: START - 40 * MINUTE,
    to: START + 45 * MINUTE,
    lines: [line(START - 9 * MINUTE, 'Before you asked.'), line(START + 40 * MINUTE, 'Since you asked.')],
  });
  const later = START + 60 * MINUTE;
  meet.hold({ code: CODE, from: later, to: later + 9 * MINUTE, lines: [line(later, 'Another one.')] });
  const time = { byHand: true, startsAt: START, endsAt: START + 120 * MINUTE, overAt: START + 1000, wentOn: true };
  expect(texts(await find(meet, {}, ownTime(time, [])))).toEqual(['Since you asked.']);
});

it('reads every page, and says who spoke as Google labels them; without a label nobody is named', async () => {
  const meet = fakeMeet(2);
  meet.hold({
    code: CODE,
    from: START,
    to: END,
    lines: [
      line(START, 'One.'),
      { ...line(START + 1000, 'Two.'), person: { phoneUser: { displayName: '+1 *** *** **00' } } },
      { ...line(START + 2000, 'Three.'), person: { anonymousUser: { displayName: 'Guest' } } },
      { ...line(START + 3000, 'Four.'), person: { anonymousUser: {} } },
      { ...line(START + 4000, 'Five.'), person: {} },
    ],
  });
  const answer = await find(meet);
  expect(answer).toMatchObject({ kind: 'found' });
  if (answer.kind !== 'found') return;
  expect(answer.transcripts[0]?.lines).toEqual([
    line(START, 'One.'),
    line(START + 1000, 'Two.', '+1 *** *** **00'),
    line(START + 2000, 'Three.', 'Guest'),
    { at: START + 3000, text: 'Four.' },
    { at: START + 4000, text: 'Five.' },
  ]);
});

it('says when transcription was off, and waits while the meeting is on or has only just ended', async () => {
  const off = fakeMeet();
  off.hold({ code: CODE, from: START, to: END, lines: [], off: true });
  expect(await find(off, { now: () => END + 5 * MINUTE })).toEqual({ kind: 'not_there', reason: 'not_ready' });
  expect(await find(off)).toEqual({ kind: 'not_there', reason: 'transcription_off' });
  const on = fakeMeet();
  on.hold({ code: CODE, from: START, to: undefined, lines: [] });
  expect(await find(on)).toEqual({ kind: 'not_there', reason: 'not_ready' });
  expect(await find(fakeMeet())).toEqual({ kind: 'not_there', reason: 'not_ready' });
});

it('a permission that is missing or was ended is said as that, after one new token at most', async () => {
  expect(await find(fakeMeet(), { read: null })).toEqual({ kind: 'not_there', reason: 'sign_in_ended' });
  const ended = fakeMeet();
  ended.tokenAnswer = () => json({ error: 'invalid_grant' }, 400);
  expect(await find(ended)).toEqual({ kind: 'not_there', reason: 'sign_in_ended' });
  const refused = fakeMeet();
  refused.answers = () => refusal(401, 'UNAUTHENTICATED');
  expect(await find(refused)).toEqual({ kind: 'not_there', reason: 'sign_in_ended' });
  expect([refused.asked.length, refused.tokens]).toEqual([2, 2]);
});

it('a busy Google is left alone for as long as it asks; a changed answer is a failure and not half a transcript', async () => {
  const busy = fakeMeet();
  busy.answers = () => json({}, 429, { 'retry-after': '120' });
  expect(await find(busy)).toEqual({ kind: 'failed', reason: 'busy', retryAfterMs: 120_000 });
  expect(busy.asked).toHaveLength(1);
  const changed = fakeMeet();
  changed.answers = () => json({ conferenceRecords: [{ name: 'something else' }] });
  expect(await find(changed)).toEqual({ kind: 'failed', reason: 'not_understood' });
  const turning = fakeMeet();
  turning.answers = () => json({ conferenceRecords: [], nextPageToken: 'same' });
  expect(await find(turning)).toEqual({ kind: 'failed', reason: 'not_understood' });
  expect(turning.asked.length).toBeLessThan(4);
  const page = fakeMeet();
  page.answers = () => new Response('<html>Sorry</html>', { headers: { 'content-type': 'text/html' } });
  expect(await find(page)).toEqual({ kind: 'failed', reason: 'not_understood' });
  const broken = fakeMeet();
  broken.answers = () => json({}, 500);
  expect(await find(broken)).toEqual({ kind: 'failed', reason: 'provider_error' });
  const away = fakeMeet();
  away.answers = () => Promise.reject(new TypeError('no network'));
  expect(await find(away)).toEqual({ kind: 'failed', reason: 'unreachable' });
});

it('only a room of Google Meet has a code, and nothing else gets into the question', async () => {
  expect(meetingCode(`${LINK}?authuser=0`)).toBe(CODE);
  for (const other of [
    'https://meet.example.com/aaa-bbbb-ccc',
    'http://meet.google.com/aaa-bbbb-ccc',
    'https://meet.google.com/lookup/abc',
    'https://meet.google.com/aaa-bbbb-ccc%22%20OR',
    'nothing',
  ])
    expect(meetingCode(other)).toBeUndefined();
});

it('has Google write a transcript of one room, and tells a plan without them from a refusal', async () => {
  const meet = fakeMeet();
  const flip = (on: boolean, more: Parameters<typeof meetTranscripts>[1] = {}) =>
    meetTranscripts(meet, more).switchOn?.({ link: LINK, on, signal });
  expect(await flip(true)).toBe('done');
  expect(await flip(false)).toBe('done');
  const mask = 'config.artifactConfig.transcriptionConfig.autoTranscriptionGeneration';
  expect(meet.changes).toEqual([`spaces/room-one ${mask} ON`, `spaces/room-one ${mask} OFF`]);
  // Nothing says which way Google answers for a plan without transcripts: both are read.
  meet.takes = () => undefined;
  expect(await flip(true)).toBe('not_included');
  // Off is what Google says is off.
  expect(await flip(false)).toBe('still_on');
  meet.takes = () => 'ON';
  expect(await flip(false)).toBe('still_on');
  expect(await flip(true, { settings: null })).toBe('no_permission');
  for (const [answer, says] of [
    [refusal(400, 'FAILED_PRECONDITION'), 'not_included'],
    [refusal(403, 'PERMISSION_DENIED'), 'refused'],
    [refusal(403, 'PERMISSION_DENIED', 'SERVICE_DISABLED'), 'api_off'],
    [refusal(401, 'UNAUTHENTICATED'), 'sign_in_ended'],
    [json({}, 503), 'unreachable'],
  ] as const) {
    meet.answers = () => answer.clone();
    expect(await flip(true)).toBe(says);
  }
});
