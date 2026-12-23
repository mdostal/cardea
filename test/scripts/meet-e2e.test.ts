// PANT-3224: the pure parts of `cardea check live meeting` (scripts/live/meet-e2e-lib.mjs). The run itself
// needs signed-in Google profiles and is recorded in docs/live-checks.yaml, never run here.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  assessL1,
  bookingWindow,
  firstAudio,
  forbiddenSwitches,
  heardAs,
  isoWithOffset,
  type L1Run,
  QUESTIONS,
} from '../../scripts/live/meet-e2e-lib.mjs';
import { meetingMeasurementProblems } from '../../scripts/live-checks.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const T0 = Date.parse('2026-12-22T10:00:00Z');

/** Question `n` (from 0) of `run`; every run here has three. */
function turnOf(run: L1Run, n: number) {
  const turn = run.turns?.[n];
  if (turn === undefined) throw new Error(`no question ${n + 1}`);
  return turn;
}

/** A run that met every deadline: joined 12 s in, three questions answered audibly within 1.4 s. */

function goodRun(): L1Run {
  return {
    time: '2026-12-22T10:00:00Z',
    gate: 'strict',
    startsAt: T0,
    joinedAt: T0 + 12_000,
    opening: { heard: true, replySpoken: true },
    receive: { tester: 0.05, receptionist: null },
    turns: [0, 1, 2].map((n) => ({
      heard: true,
      replySpoken: true,
      end: T0 + 60_000 * (n + 1),
      firstAudioAt: T0 + 60_000 * (n + 1) + 1400,
      rms: 0.04,
    })),
  };
}

describe('the recorded questions', () => {
  it('ships one 24 kHz mono 16-bit WAV per question', () => {
    expect(QUESTIONS).toHaveLength(3);
    for (const { file } of QUESTIONS) {
      const path = join(repoRoot, 'scripts', 'live', 'questions', file);
      expect(existsSync(path)).toBe(true);
      const wav = readFileSync(path);
      expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
      expect(wav.readUInt16LE(22)).toBe(1);
      expect(wav.readUInt32LE(24)).toBe(24000);
      expect(wav.readUInt16LE(34)).toBe(16);
    }
  });
});

describe('booking window', () => {
  it('starts three minutes ahead on a whole minute and lasts fifteen', () => {
    const { start, end } = bookingWindow(T0 + 20_000);
    expect(new Date(start).toISOString()).toBe('2026-12-22T10:04:00.000Z');
    expect(end - start).toBe(15 * 60_000);
  });

  it('writes local time with the offset', () => {
    expect(isoWithOffset(T0, -60)).toBe('2026-12-22T11:00:00+01:00');
    expect(isoWithOffset(T0, 300)).toBe('2026-12-22T05:00:00-05:00');
    expect(isoWithOffset(T0, 0)).toBe('2026-12-22T10:00:00+00:00');
  });
});

describe('heardAs', () => {
  it('accepts the question with a recogniser slip and refuses another sentence', () => {
    expect(heardAs('Can you take a message for me?', 'can you take a message for me')).toBe(true);
    expect(heardAs('Can I book a meeting next week?', 'Can I book a meeting next weak')).toBe(true);
    expect(heardAs('Who am I speaking with?', 'Hello, can you hear me?')).toBe(false);
    expect(heardAs('Who am I speaking with?', null)).toBe(false);
  });
});

describe('forbiddenSwitches', () => {
  it('names automation, debugging, headless and fake media switches by name only', () => {
    expect(
      forbiddenSwitches([
        '--user-data-dir=/x',
        '--enable-automation',
        '--remote-debugging-port=0',
        '--headless=new',
        '--use-fake-ui-for-media-stream',
        '--mute-audio',
      ]),
    ).toEqual(['--enable-automation', '--remote-debugging-port', '--headless', '--use-fake-ui-for-media-stream']);
    expect(forbiddenSwitches(['--ozone-platform=x11', '--no-first-run'])).toEqual([]);
  });
});

describe('firstAudio', () => {
  it('finds the first window above silence after the question and the RMS from there', () => {
    const samples = [
      { at: 100, rms: 0.3 },
      { at: 200, rms: 0.0005 },
      { at: 300, rms: 0.03 },
      { at: 400, rms: 0.04 },
    ];
    expect(firstAudio(samples, 150)).toEqual({ at: 300, rms: 0.0354 });
    expect(firstAudio(samples, 400)).toEqual({ at: null, rms: 0 });
  });
});

describe('assessL1', () => {
  it('passes a run that met every deadline, and the ledger accepts it', () => {
    const result = assessL1(goodRun());
    expect(result.status).toBe('passed');
    expect(result.measurements).toMatchObject({ joined_after_s: 12, turns: [{ first_audio_ms: 1400 }, {}, {}] });
    expect(
      meetingMeasurementProblems(result.measurements, { status: 'passed', level: 'L1', date: '2026-12-22' }),
    ).toEqual([]);
  });

  const failures: Array<[string, (run: L1Run) => void, RegExp]> = [
    ['a sign-in challenge', (run) => (run.challenge = 'challenge:phone'), /stopped: sign-in challenge:phone/],
    ['no join', (run) => (run.joinedAt = null), /did not join/],
    ['a late join', (run) => (run.joinedAt = T0 + 75_000), /joined 75 s after the start/],
    ['zero receive energy', (run) => (run.receive = { tester: 0, receptionist: null }), /^inconclusive: transport/],
    ['an unheard disclosure', (run) => (run.opening = { heard: false, replySpoken: true }), /opening disclosure/],
    ['a greeting alone', (run) => (run.turns = []), /0 of 3 questions/],
    ['an unmatched turn', (run) => (turnOf(run, 1).heard = false), /question 2: no matching turn.heard/],
    [
      'a model frame without reply.spoken',
      (run) => (turnOf(run, 0).replySpoken = false),
      /question 1: no reply.spoken/,
    ],
    ['no audio at the tester', (run) => (turnOf(run, 2).firstAudioAt = null), /question 3: no reply audio/],
    ['a slow reply', (run) => (turnOf(run, 0).firstAudioAt = T0 + 60_000 + 3200), /after 3200 ms/],
    ['silent reply audio', (run) => (turnOf(run, 0).rms = 0), /question 1: the reply audio was silent/],
  ];
  for (const [name, change, reason] of failures) {
    it(`fails ${name} with its reason, in a form the ledger accepts`, () => {
      const run = goodRun();
      change(run);
      const result = assessL1(run);
      expect(result.status).toBe('failed');
      expect(result.measurements.reason).toMatch(reason);
      expect(
        meetingMeasurementProblems(result.measurements, { status: 'failed', level: 'L1', date: '2026-12-22' }),
      ).toEqual([]);
    });
  }
});
