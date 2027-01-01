// PANT-4528: the moment for a remark, judged on a played talk of ten minutes between two people. Invented sentences.
import { describe, expect, it } from 'vitest';
import {
  createRemarkWatch,
  REMARK_GAP_MS,
  REMARK_NOT_BEFORE_MS,
  REMARK_OPEN_QUESTION_MS,
  REMARK_QUIET_MS,
  remarkOf,
} from '../../src/meetings/behaviour/remark.js';

const LOOK_EVERY = 200;
const WORDS_COME_AFTER = 900;

/** Plays a talk: each line is somebody speaking for a while, then a pause. The words come a little after the voice. */
function player() {
  let now = 1_000_000;
  const watch = createRemarkWatch({ now: () => now });
  const due: { at: number; line: number; quiet: number }[] = [];
  const begun = now;
  let quiet = 0;
  let words: { at: number; text: string; putTo: boolean } | undefined;
  watch.began();
  const step = (speaking: boolean, line: number, takes: boolean) => {
    now += LOOK_EVERY;
    quiet = speaking ? 0 : quiet + LOOK_EVERY;
    if (words !== undefined && now >= words.at) {
      watch.heard(words.text, words.putTo);
      words = undefined;
    }
    watch.look(speaking);
    if (!watch.due()) return;
    due.push({ at: now - begun, line, quiet });
    if (takes) {
      watch.take();
      watch.own(now + 3_000);
    }
  };
  return {
    watch,
    due,
    pass(ms: number) {
      now += ms;
    },
    /** `gaps`: thinking pauses inside the sentence, in ms. */
    line(
      at: number,
      text: string,
      pause: number,
      { gaps = [], putTo = false, takes = true }: { gaps?: number[]; putTo?: boolean; takes?: boolean } = {},
    ) {
      const speaks = Math.max(1_500, text.length * 65);
      for (const gap of [...gaps, undefined]) {
        for (let t = 0; t < speaks / (gaps.length + 1); t += LOOK_EVERY) step(true, at, takes);
        if (gap !== undefined) for (let t = 0; t < gap; t += LOOK_EVERY) step(false, at, takes);
      }
      words = { at: now + WORDS_COME_AFTER, text, putTo };
      for (let t = 0; t < pause; t += LOOK_EVERY) step(false, at, takes);
    },
  };
}

describe('a played talk of ten minutes', () => {
  it('it never speaks inside a sentence or on top of one, not after a question to somebody, and seldom at all', () => {
    const play = player();
    const lines: [string, number, { gaps?: number[]; putTo?: boolean }?][] = [
      ['So, let us go through the garden, one thing after the other.', 1_200],
      ['The fence first. It is from last spring, and the paint comes off at the bottom.', 2_500],
      ['I thought about, um, the green one, and then about the grey one.', 3_000, { gaps: [5_000] }],
      ['Dana, what do you think of the grey one?', 12_000, { putTo: true }],
      ['It is fine with me.', 1_000],
      ['And the gate, well', 9_000],
      ['the gate needs a new lock.', 5_000],
      ['How long does the paint have to dry?', 10_000],
      ['Two days, I think.', 700],
      ['Then we start on Monday, and we do the gate on Wednesday.', 4_600],
    ];
    let at = 0;
    for (let round = 0; round < 7; round += 1)
      for (const [text, pause, more] of lines) {
        play.line(at, text, pause, more);
        at += 1;
      }
    expect(play.due.length).toBeGreaterThan(0);
    expect(play.due.length).toBeLessThanOrEqual(4);
    for (const { at: when, line, quiet } of play.due) {
      const [text, , more] = lines[line % lines.length] as (typeof lines)[number];
      expect(when, text).toBeGreaterThan(REMARK_NOT_BEFORE_MS);
      expect(more?.putTo, text).not.toBe(true);
      expect(text).toMatch(/[.?]$/);
      expect(quiet, text).toBeGreaterThanOrEqual(text.endsWith('?') ? REMARK_OPEN_QUESTION_MS : REMARK_QUIET_MS);
    }
    for (const [index, one] of play.due.entries())
      if (index > 0) expect(one.at - (play.due[index - 1]?.at ?? 0)).toBeGreaterThanOrEqual(REMARK_GAP_MS);
  });
});

describe('one pause', () => {
  /** After two and a half minutes, one line and a pause. */
  const after = (text: string, pause: number, more: { gaps?: number[]; putTo?: boolean } = {}) => {
    const play = player();
    play.pass(150_000);
    play.line(0, text, pause, { ...more, takes: false });
    return play.due.length > 0;
  };

  it.each([
    ['a finished sentence and four seconds', 'The gate is green.', 6_000, {}, true],
    ['less than that', 'The gate is green.', 3_600, {}, false],
    ['a sentence that goes on', 'The gate is, well,', 20_000, {}, false],
    ['no mark at its end', 'the gate is green', 20_000, {}, false],
    ['trailing off', 'The gate is green, but…', 20_000, {}, false],
    ['a question nobody took for eight seconds', 'What colour was the gate?', 10_000, {}, true],
    ['a question after five', 'What colour was the gate?', 5_000, {}, false],
    ['a question to somebody by name', 'Dana, what colour was the gate?', 30_000, { putTo: true }, false],
    [
      'a long thinking pause inside a sentence',
      'I thought about the green one, and the grey one.',
      1_000,
      { gaps: [9_000] },
      false,
    ],
  ] as const)('%s', (_what, text, pause, more, expected) => {
    expect(after(text, pause, more as { gaps?: number[]; putTo?: boolean })).toBe(expected);
  });

  it('not where nobody is shown speaking', () => {
    let now = 1_000_000;
    const watch = createRemarkWatch({ now: () => now });
    watch.began();
    now += 200_000;
    // The words come, and the page shows nobody.
    watch.look(false);
    watch.heard('The gate is green.', false);
    for (let i = 0; i < 60; i += 1) {
      now += LOOK_EVERY;
      watch.look(false);
      expect(watch.due()).toBe(false);
    }
    // Nor where it does not look at all.
    const blind = createRemarkWatch({ now: () => now });
    blind.began();
    now += 200_000;
    blind.heard('The gate is green.', false);
    now += 20_000;
    expect(blind.due()).toBe(false);
  });

  it('is over as soon as somebody begins to speak, and does not come back', () => {
    const play = player();
    play.pass(150_000);
    play.line(0, 'The gate is green.', 5_000, { takes: false });
    const still = play.watch.take();
    expect(still()).toBe(true);
    play.watch.look(true);
    expect(still()).toBe(false);
    play.watch.look(false);
    expect([still(), play.watch.due()]).toEqual([false, false]);
  });
});

describe('what is left of the words', () => {
  it.each([
    ['The paint needs two days to dry.', 'The paint needs two days to dry.'],
    ['One. Two. Three.', 'One. Two.'],
    ['You said Monday. Shall I note that?', 'You said Monday.'],
    ['Hello everyone! The paint needs two days.', 'The paint needs two days.'],
    ['NOTHING', undefined],
    ['Nothing.', undefined],
    ['Nothing to add.', undefined],
    ['How can I help?', undefined],
    ['Let me know if you need anything.', undefined],
    ['', undefined],
    [`${'very '.repeat(80)}long.`, undefined],
  ])('%s', (reply, kept) => {
    expect(remarkOf(reply, 'Robin')).toBe(kept);
  });
});
