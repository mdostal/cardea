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

/** What `now` has beyond `old`: behind its last words, or behind as many words as it had. */
function beyond(old: readonly string[], now: readonly string[]): readonly string[] {
  const end = old.slice(-3);
  for (let at = now.length - end.length; at >= 0; at -= 1)
    if (same(now.slice(at, at + end.length), end)) return now.slice(at + end.length);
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
          return row.speaker === speaker && (same(last, words) || same(last.slice(0, 2), words.slice(0, 2)));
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
