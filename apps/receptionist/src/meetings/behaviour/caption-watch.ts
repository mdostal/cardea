// What in the captions is new (PANT-4524): a voice whose words came without a name gets one only from a caption that was
// written at that time. An old line of somebody else stays on the page for minutes and says nothing about who spoke now.
import { plain } from './text.js';

/** A caption while it is still being written: whose tile, and the words so far. */
export interface CaptionRow {
  speaker?: string;
  text: string;
}

/** How long before the recognizer had the words their caption may have been written. */
export const CAPTION_NEAR_MS = 3_000;
/** How many states of one caption are remembered. */
const STATES_MAX = 200;

interface Row {
  speaker?: string;
  /** What it said, and since when; the last one is what it says now. */
  states: { at: number; words: string[] }[];
}

const wordsOf = (text: string): string[] => plain(text).split(' ').filter(Boolean);
const same = (a: readonly string[], b: readonly string[]): boolean => a.join(' ') === b.join(' ');

/** Whether `words` continues the same caption row as `last`, even if Meet edited an earlier word. */
function continues(last: readonly string[], words: readonly string[]): boolean {
  if (same(last, words)) return true;
  if (last.length > 0 && same(last.slice(0, 2), words.slice(0, 2))) return true;
  if (last.length >= 3 && words.length >= last.length - 1 && last[0] === words[0]) {
    const end = last.slice(-2);
    const expected = last.length - 2;
    for (let at = Math.max(0, expected - 2); at <= Math.min(words.length - 2, expected + 2); at += 1)
      if (same(words.slice(at, at + 2), end)) return true;
  }
  return false;
}

/** What `now` has beyond `old`: behind its last words, or behind as many words as it had. */
function beyond(old: readonly string[], now: readonly string[]): readonly string[] {
  if (old.length === 0) return now;
  const max = Math.min(3, old.length);
  for (let len = max; len >= 2; len -= 1) {
    const end = old.slice(-len);
    const expected = old.length - len;
    // Match nearest the old end, so repeated words in one row ("Ember be quiet. Ember be quiet") still show the new ones.
    let best = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let at = 0; at <= now.length - len; at += 1) {
      if (!same(now.slice(at, at + len), end)) continue;
      const dist = Math.abs(at - expected);
      if (dist < bestDist) {
        best = at;
        bestDist = dist;
      }
    }
    if (best >= 0 && (len >= 3 || bestDist <= 3)) return now.slice(best + len);
  }
  return now.slice(old.length);
}

export interface CaptionWatch {
  /** One look at the captions; what stood there at the first look is old. */
  look(rows: readonly CaptionRow[]): void;
  /** The captions with only the words that were written from shortly before `at` on. */
  since(at: number): CaptionRow[];
}

export function createCaptionWatch(clock: { now(): number }): CaptionWatch {
  let rows: Row[] | undefined;
  return {
    look(next) {
      const before = [...(rows ?? [])];
      const at = rows === undefined ? Number.NEGATIVE_INFINITY : clock.now();
      rows = next.map(({ speaker, text }) => {
        const words = wordsOf(text);
        // The same caption begins the same, or has not changed.
        const from = before.findIndex((row) => {
          const last = row.states.at(-1)?.words ?? [];
          return row.speaker === speaker && continues(last, words);
        });
        const [row] = from < 0 ? [] : before.splice(from, 1);
        const states = row?.states ?? [];
        if (states.length === 0 || !same(states.at(-1)?.words ?? [], words)) states.push({ at, words });
        if (states.length > STATES_MAX) states.shift();
        return { ...(speaker === undefined ? {} : { speaker }), states };
      });
    },
    since(at) {
      return (rows ?? []).map(({ speaker, states }) => {
        const now = states.at(-1)?.words ?? [];
        const old = states.findLast((state) => state.at < at - CAPTION_NEAR_MS)?.words;
        return {
          ...(speaker === undefined ? {} : { speaker }),
          text: (old === undefined ? now : beyond(old, now)).join(' '),
        };
      });
    },
  };
}
