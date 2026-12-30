// The sums of the load test (PANT-4297): percentiles, gaps in the sound, and the table. No I/O here.

/** One frame of phone sound. */
export const FRAME_MS = 20;
/** A pause between two pieces of one reply that is longer than this counts as late sound. */
export const GAP_MS = 60;
/** What the stand-ins always take: to notice the caller stopped, to think, and to begin to speak. */
export const STAND_IN = { hearMs: 200, thinkMs: 200, speakMs: 100 };
export const STAND_IN_MS = STAND_IN.hearMs + STAND_IN.thinkMs + STAND_IN.speakMs;
/** The public address the throwaway installs believe they have. It is never looked up. */
export const PUBLIC_URL = 'https://load-test.example.com';

/** The value `share` (0 to 1) of the way up, by nearest rank; undefined for an empty list. */
export function percentile(values, share) {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(share * sorted.length) - 1))];
}

/** The pauses longer than `limit` between one arrival and the next, in milliseconds. */
export function gapsOf(arrivals, limit = GAP_MS) {
  const gaps = [];
  for (let i = 1; i < arrivals.length; i++) {
    const gap = arrivals[i] - arrivals[i - 1];
    if (gap > limit) gaps.push(gap);
  }
  return gaps;
}

/**
 * The silences a caller hears inside one reply: Cardea sends up to 200 ms ahead, so a late piece is only heard
 * when everything before it has played. `pieces` are `{ at, bytes }` of 8 kHz mu-law, in order.
 */
export function holesOf(pieces) {
  const holes = [];
  let playedTo;
  for (const { at, bytes } of pieces) {
    if (playedTo !== undefined && at - playedTo > 1) holes.push(at - playedTo);
    playedTo = Math.max(playedTo ?? at, at) + bytes / 8;
  }
  return holes;
}

const round = (value) => (value === undefined ? undefined : Math.round(value));
const sum = (values) => values.reduce((total, value) => total + value, 0);

/**
 * The sound of one part, from what the callers and the listening service measured (`read` of world.mjs).
 * Undefined when nobody called.
 */
export function soundOf(calls, streams) {
  if (calls.length === 0) return undefined;
  const turns = calls.flatMap((call) => call.turns);
  const delays = turns.flatMap((turn) => (turn.delayMs === undefined ? [] : [turn.delayMs]));
  const gaps = streams.flatMap((stream) => stream.gaps);
  const holes = calls.flatMap((call) => call.holes);
  const problems = [...new Set(calls.flatMap((call) => call.problem ?? []))];
  return {
    calls: calls.length,
    /** From placing the call to the first sound of the greeting; the longest of them. */
    greeting_ms: round(
      percentile(
        calls.flatMap((call) => call.greetingMs ?? []),
        1,
      ),
    ),
    turns: turns.length,
    lost_turns: turns.filter((turn) => turn.lost).length,
    dropped_calls: calls.filter((call) => call.droppedByCardea).length,
    first_reply_ms: {
      median: round(percentile(delays, 0.5)),
      p95: round(percentile(delays, 0.95)),
      worst: round(percentile(delays, 1)),
    },
    // The caller's 20 ms frames as they come out of Cardea at the listening service.
    frames: sum(streams.map((stream) => stream.frames)),
    late_frames: gaps.length,
    longest_gap_ms: round(Math.max(0, ...gaps)),
    heard_silences: holes.length,
    longest_silence_ms: round(Math.max(0, ...holes)),
    missing_audio_ms: sum(turns.map((turn) => turn.missingMs)),
    /** Frames the test itself sent late: above a few, the machine could not even keep the test on time. */
    ...(problems.length > 0 ? { problems } : {}),
    test_late_frames: sum(calls.map((call) => call.lateSends)),
  };
}

/** Rows of cells as aligned plain text; the first row is the heading. */
export function table(rows) {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => String(row[column]).length)));
  const line = (row) =>
    row
      .map((cell, column) =>
        column === 0 ? String(cell).padEnd(widths[column]) : String(cell).padStart(widths[column]),
      )
      .join('  ')
      .trimEnd();
  return [line(rows[0]), widths.map((width) => '-'.repeat(width)).join('  '), ...rows.slice(1).map(line)].join('\n');
}
