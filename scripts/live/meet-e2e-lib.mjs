// The pure parts of `cardea check live meeting` (PANT-3224): the booking window, matching what the
// receptionist heard against the question, the browser switches a receptionist seat must not carry
// (D96), aggregate receive energy, and turning what one run observed into the ledger's result.
// No I/O and no clock: scripts/live/meet-e2e.mjs supplies both. test/scripts/meet-e2e.test.ts tests it.
import { MEETING_JOIN_SECONDS, MEETING_L1_TURNS, MEETING_REPLY_MS } from '../live-checks.mjs';

/** The recorded questions (synthetic speech, scripts/live/questions/) and the words each must be heard as. */
export const QUESTIONS = Object.freeze([
  { file: 'q1.wav', text: 'Can you take a message for me?' },
  { file: 'q2.wav', text: 'Who am I speaking with?' },
  { file: 'q3.wav', text: 'Can I book a meeting next week?' },
]);

/** The test booking: 15 minutes, starting three minutes from now on a whole minute. */
export const BOOKING_LEAD_MS = 3 * 60_000;
export const BOOKING_LENGTH_MS = 15 * 60_000;

/** An RMS (0 to 1) at or below this is silence: about -54 dBFS, under the hiss of a quiet room. */
export const SILENCE_RMS = 0.002;

/** `at` as an ISO 8601 time with its offset in the time zone offset `offsetMinutes` (Date#getTimezoneOffset). */
export function isoWithOffset(at, offsetMinutes) {
  const local = new Date(at - offsetMinutes * 60_000);
  const sign = offsetMinutes > 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  const zone = `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  return `${local.toISOString().slice(0, 19)}${zone}`;
}

/** The start and end (epoch ms) of the test booking asked for at `now`. */
export function bookingWindow(now) {
  const start = Math.ceil((now + BOOKING_LEAD_MS) / 60_000) * 60_000;
  return { start, end: start + BOOKING_LENGTH_MS };
}

const words = (text) =>
  String(text ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9' ]+/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 0);

/** Words that carry no meaning of their own, ignored when a transcript is matched. */
const FILLER = new Set(['a', 'an', 'the', 'i', 'me', 'for', 'to', 'of', 'am', 'is', 'are', 'can', 'you', 'with']);

/**
 * True when `heard` (a turn.heard transcript) is the question `expected`: at least two thirds of the
 * question's meaningful words appear in it, so a slip of the recogniser still counts and another
 * sentence does not.
 */
export function heardAs(expected, heard) {
  const wanted = words(expected).filter((word) => !FILLER.has(word));
  if (wanted.length === 0) return false;
  const got = new Set(words(heard));
  return wanted.filter((word) => got.has(word)).length / wanted.length >= 2 / 3;
}

/**
 * Chrome switches a receptionist seat must never carry (D96, PANT-3236): automation, test and debugging
 * switches, headless mode and fake media devices. Returns the ones found in `args`, by name only.
 */
export function forbiddenSwitches(args) {
  const rules = [
    /^--enable-automation$/,
    /^--remote-debugging-(port|pipe|address)(=|$)/,
    /^--headless(=|$)/,
    /^--test-type(=|$)/,
    /^--use-fake-(ui-for-media-stream|device-for-media-stream)(=|$)/,
    /^--use-file-for-fake-(audio|video)-capture(=|$)/,
  ];
  return [...new Set(args.filter((arg) => rules.some((rule) => rule.test(arg))).map((arg) => arg.split('=')[0]))];
}

/** The aggregate RMS of a run of RMS windows of equal length (0 when there are none). */
export function aggregateRms(windows) {
  if (windows.length === 0) return 0;
  return Math.sqrt(windows.reduce((sum, rms) => sum + rms * rms, 0) / windows.length);
}

const round = (value, places) => Number(value.toFixed(places));

/**
 * The first moment (epoch ms) after `after` at which the tester received sound above silence, and the
 * aggregate RMS of what it received from then until `until`. `samples` are `{ at, rms }` windows.
 */
export function firstAudio(samples, after, until = Number.POSITIVE_INFINITY) {
  const window = samples.filter((sample) => sample.at > after && sample.at <= until);
  const first = window.find((sample) => sample.rms > SILENCE_RMS);
  if (first === undefined) return { at: null, rms: round(aggregateRms(window.map((s) => s.rms)), 4) };
  const reply = window.filter((sample) => sample.at >= first.at).map((sample) => sample.rms);
  return { at: first.at, rms: round(aggregateRms(reply), 4) };
}

/**
 * The ledger result of one L1 run from what it observed:
 * - `time` (ISO), `gate`, `startsAt` (the booking's start) and `joinedAt` (in_meeting), epoch ms or null;
 * - `challenge`: the sign-in challenge that stopped the run, or `stopped`: why it stopped before measuring;
 * - `opening`: `{ heard, replySpoken }`, the disclosure at the tester and its reply.spoken (turn 0);
 * - `receive`: aggregate RMS at `tester` and `receptionist` (null when that end cannot be read);
 * - `turns`: per question `{ heard, replySpoken, firstAudioAt, end, rms }`.
 * A join, a greeting or a model frame alone never passes: every question needs its own turn.heard,
 * reply.spoken and audible reply at the tester within the deadline.
 */
export function assessL1(run) {
  const turns = (run.turns ?? []).map((turn) => ({
    heard: turn.heard === true,
    reply_spoken: turn.replySpoken === true,
    first_audio_ms: turn.firstAudioAt == null || turn.end == null ? null : Math.round(turn.firstAudioAt - turn.end),
    receive_rms: turn.rms ?? null,
  }));
  const joined =
    run.joinedAt == null || run.startsAt == null ? null : round(Math.max(0, (run.joinedAt - run.startsAt) / 1000), 1);
  const tester = run.receive?.tester ?? null;
  const measurements = {
    level: 'L1',
    time: run.time,
    gate: run.gate,
    joined_after_s: joined,
    receive: { tester, receptionist: run.receive?.receptionist ?? null },
    opening: { heard: run.opening?.heard === true, reply_spoken: run.opening?.replySpoken === true },
    turns,
  };
  const reason = whyFailed(run, measurements);
  return reason === undefined
    ? { status: 'passed', measurements }
    : { status: 'failed', measurements: { ...measurements, reason } };
}

function whyFailed(run, m) {
  if (run.challenge) return `stopped: sign-in ${run.challenge}`;
  if (run.stopped) return `stopped: ${run.stopped}`;
  if (m.joined_after_s === null) return 'the receptionist did not join';
  if (m.joined_after_s > MEETING_JOIN_SECONDS)
    return `the receptionist joined ${m.joined_after_s} s after the start (limit ${MEETING_JOIN_SECONDS} s)`;
  // Nothing reached the tester at all: the call carried no audio, which says nothing about the receptionist.
  if (!(m.receive.tester > 0))
    return 'inconclusive: transport failure, zero receive energy at the tester; retry with a distinct consenting participant';
  if (!m.opening.heard) return 'the tester did not hear the opening disclosure';
  if (!m.opening.reply_spoken) return 'no reply.spoken for the opening disclosure';
  if (m.turns.length < MEETING_L1_TURNS) return `${m.turns.length} of ${MEETING_L1_TURNS} questions were asked`;
  for (const [at, turn] of m.turns.entries()) {
    const n = at + 1;
    if (!turn.heard) return `question ${n}: no matching turn.heard`;
    if (!turn.reply_spoken) return `question ${n}: no reply.spoken`;
    if (turn.first_audio_ms === null) return `question ${n}: no reply audio reached the tester`;
    if (turn.first_audio_ms > MEETING_REPLY_MS)
      return `question ${n}: reply audio reached the tester after ${turn.first_audio_ms} ms (limit ${MEETING_REPLY_MS} ms)`;
    if (!(turn.receive_rms > 0)) return `question ${n}: the reply audio was silent`;
  }
  return undefined;
}
