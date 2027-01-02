// The shared helper must take out every character the separate lists in the code took out before it, and where
// those lists kept a character on purpose it must keep it. The old lists are written here, as ranges of numbers.
import { describe, expect, it } from 'vitest';
import {
  escapedForTerminal,
  type HiddenSet,
  holdsHidden,
  type StripOptions,
  withoutByteOrderMark,
  withoutHidden,
} from '../../src/text/hidden.js';

type Range = readonly [number, number];
const C0: Range = [0x00, 0x1f];
const DEL_C1: Range = [0x7f, 0x9f];
const MARKS: readonly Range[] = [
  [0x061c, 0x061c],
  [0x200e, 0x200f],
  [0x202a, 0x202e],
  [0x2066, 0x2069],
];
const KEEP_LINES: readonly Range[] = [[0x00, 0x08], [0x0b, 0x1f], DEL_C1];

/** Each place that had its own list: what it removed, and how it asks the helper now. */
const PLACES: { place: string; removed: readonly Range[]; set: HiddenSet; options?: StripOptions; exact: boolean }[] = [
  {
    place: 'events/types.ts, channels/text/text.ts',
    removed: [...KEEP_LINES, ...MARKS],
    set: 'direction',
    options: { keep: '\t\n' },
    exact: true,
  },
  {
    place: 'takeover/operator-line.ts, channels/notices.ts, contact-import/parse.ts',
    removed: [C0, DEL_C1, ...MARKS],
    set: 'direction',
    exact: true,
  },
  {
    place: 'meetings/companion/delivery.ts',
    removed: [[0x00, 0x09], [0x0b, 0x1f], DEL_C1, ...MARKS],
    set: 'direction',
    options: { keep: '\n' },
    exact: true,
  },
  {
    place: 'screening/config.ts, meetings/behaviour/about.ts, log/audit.ts',
    removed: [C0, DEL_C1],
    set: 'control',
    exact: true,
  },
  {
    place: 'triage/inbound.ts, triage/quarantine.ts',
    removed: [[0x00, 0x08], [0x0b, 0x0c], [0x0e, 0x1f], DEL_C1],
    set: 'control',
    options: { keep: '\t\n\r' },
    exact: true,
  },
  // These two took C0 and DEL only; the C1 controls go as well now.
  {
    place: 'live-face/model.ts, meet-browser/join-error.ts',
    removed: [C0, [0x7f, 0x7f]],
    set: 'control',
    exact: false,
  },
  // These name only the code points somebody had met; category Cf holds the others that do not show either.
  {
    place: 'control/untrusted.ts',
    removed: [...KEEP_LINES, ...MARKS, [0x200b, 0x200d], [0x2060, 0x2060], [0xfeff, 0xfeff]],
    set: 'hidden',
    options: { keep: '\t\n' },
    exact: false,
  },
  {
    place: 'adapters/character/catalogue.ts',
    removed: [
      [0x200b, 0x200f],
      [0x202a, 0x202e],
      [0x2066, 0x2069],
    ],
    set: 'hidden',
    exact: false,
  },
];

const inside = (ranges: readonly Range[], point: number) => ranges.some(([from, to]) => point >= from && point <= to);
const isSurrogate = (point: number) => point >= 0xd800 && point <= 0xdfff;

describe('hidden characters', () => {
  it.each(PLACES)('$place: every character removed before is removed now', ({ removed, set, options, exact }) => {
    const wrong: string[] = [];
    for (let point = 0; point <= 0x10ffff; point += 1) {
      if (isSurrogate(point)) continue;
      const char = String.fromCodePoint(point);
      const gone = withoutHidden(char, set, options) === '';
      const before = inside(removed, point);
      if (before && !gone) wrong.push(`kept U+${point.toString(16)}`);
      if (!before && gone) {
        // More may go only where the place asks for it, and only a character without a shape.
        if (exact || !/[\p{Cc}\p{Cf}]/u.test(char)) wrong.push(`removed U+${point.toString(16)}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('the terminal form spells every character the old form spelt, and nothing that shows', () => {
    const before: readonly Range[] = [DEL_C1, [0x2028, 0x202e], [0x2066, 0x2069]];
    for (let point = 0x20; point <= 0xffff; point += 1) {
      if (isSurrogate(point)) continue;
      const char = String.fromCodePoint(point);
      const spelt = escapedForTerminal(char);
      if (inside(before, point)) expect(spelt).toBe(`\\u${point.toString(16).padStart(4, '0')}`);
      else if (!/[\p{Cc}\p{Cf}]/u.test(char)) expect(spelt).toBe(char);
    }
  });

  it('keeps the joiners of Persian, Hindi and emoji where a text is somebody’s words', () => {
    const joiner = String.fromCodePoint(0x200d);
    const words = `a${joiner}b${String.fromCodePoint(0x200c)}c`;
    expect(withoutHidden(words, 'direction')).toBe(words);
    expect(withoutHidden(words, 'hidden')).toBe('abc');
  });

  it('leaves one space for a run when asked, and finds without changing', () => {
    expect(withoutHidden('a\r\n\tb', 'control', { by: ' ' })).toBe('a b');
    expect(holdsHidden('plain', 'hidden')).toBe(false);
    expect(holdsHidden(`a${String.fromCodePoint(0x202e)}b`, 'direction')).toBe(true);
  });

  it('takes off one byte order mark, at the start only', () => {
    const mark = String.fromCodePoint(0xfeff);
    expect(withoutByteOrderMark(`${mark}a${mark}`)).toBe(`a${mark}`);
    expect(withoutByteOrderMark('')).toBe('');
  });
});
