// Layer 3 of the lesson checker (s23-private-index, S23.10 to S23.12): the install's own private data, compared in
// code. Every name, number and line here is invented.
import { describe, expect, it } from 'vitest';
import { LESSON_FORMAT } from '../../src/share/lesson.js';
import {
  type CheckContext,
  checkLesson,
  checkLessonFile,
  checkShareFile,
  checkShareLesson,
  type Refusal,
  type ShareCheckContext,
} from '../../src/share/lesson-check.js';
import { foldedWords, PrivateIndexBuilder, type PrivateIndexResult } from '../../src/share/private-index.js';
import { loadScanRules } from '../../src/share/rule-table.js';
import { CLEAN, QUESTION_PATTERN, RULE_WORDING, SCORING_PHRASE, STYLE_NOTE } from './fixtures.js';

const scanRules = loadScanRules();

function indexOf(build: (b: PrivateIndexBuilder) => void): PrivateIndexResult {
  const builder = new PrivateIndexBuilder();
  build(builder);
  return { ok: true, index: builder.build() };
}

const seeded = indexOf((b) => {
  b.addValue('Halvorsen');
  b.addValue('Zoë Brightwater');
  b.addValue('Quillfeather Roofing');
  b.addValue('please');
  b.addValue('+44 20 7946 0123');
  b.addValue('I need the gutters looked at before the storm next week');
});

const ctx: ShareCheckContext = { scanRules, privateIndex: seeded };

const privateRules = (lesson: unknown, context: ShareCheckContext = ctx): Refusal[] => {
  const result = checkShareLesson(lesson, context);
  return result.ok ? [] : result.refused.filter((r) => r.layer === 'private');
};
const noteRules = (text: string) => privateRules({ ...STYLE_NOTE, text }).map((r) => r.rule);

describe('the fold (S23.10)', () => {
  it('folds case and accents and splits like the improvement loop', () => {
    expect(foldedWords("Zoë's  NEW-roof, thanks")).toEqual(['zoe', 's', 'new', 'roof', 'thanks']);
  });
});

describe('layer 3, words (S23.10)', () => {
  it('refuses an indexed word, case-folded', () => {
    expect(noteRules('Tell them that halvorsen will call back.')).toEqual(['word']);
  });

  it('refuses an indexed word with its accent dropped or a possessive', () => {
    expect(noteRules('Say that zoe is out today.')).toContain('word');
    expect(noteRules('Mention brightwater’s hours first.')).toContain('word');
  });

  it('refuses an indexed word inside a brace, beside the shape refusal', () => {
    const result = checkShareLesson({ ...STYLE_NOTE, text: 'Greet {Halvorsen} by name.' }, ctx);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refused).toContainEqual({ layer: 'private', field: 'text', rule: 'word' });
    expect(result.refused).toContainEqual({ layer: 'shape', field: 'text', rule: 'brace' });
  });

  it('does not block on a common word that the install also stored', () => {
    expect(noteRules('Say please once, then wait for the answer.')).toEqual([]);
  });

  it('checks a scoring phrase too', () => {
    expect(privateRules({ ...SCORING_PHRASE, phrase: 'quillfeather thanks' }).map((r) => r.field)).toEqual(['phrase']);
  });
});

describe('layer 3, runs of 4 words (S23.10)', () => {
  it('refuses a run of 4 stored words in any letter case', () => {
    expect(noteRules('Ask if THE GUTTERS LOOKED AT matters most.')).toEqual(['run']);
  });

  it('passes 3 stored words in a row', () => {
    expect(noteRules('Ask whether the gutters come first.')).toEqual([]);
  });

  it('does not join words across a placeholder into a run', () => {
    expect(privateRules({ ...QUESTION_PATTERN, text: 'Is it before the {day} storm next week?' })).toEqual([]);
  });

  it('refuses a run split over two lessons of one file', () => {
    const file = {
      format: LESSON_FORMAT,
      share_id: '0123456789abcdef',
      lessons: [
        { ...STYLE_NOTE, text: 'Keep it calm when they say I need the' },
        { ...RULE_WORDING, text: 'Gutters looked at is a timing question.' },
      ],
    };
    const result = checkShareFile(file, ctx);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refused).toContainEqual({ layer: 'private', field: 'lessons', rule: 'run_across' });
  });
});

describe('layer 3, numbers (S23.10)', () => {
  it('refuses an indexed number spelled out or split by spaces', () => {
    expect(noteRules('Offer the line seven nine four six for urgent calls.')).toContain('number');
    expect(noteRules('Offer 7 9 4 6 for urgent calls.')).toContain('number');
  });

  it('passes a short number that is not indexed', () => {
    expect(noteRules('Keep it to 2 questions.')).toEqual([]);
  });
});

describe('refusals hold no text, clean lessons pass (S23.11)', () => {
  it('never puts the matched text in the result', () => {
    const texts = [
      'Tell them that halvorsen will call back.',
      'Ask if the gutters looked at matters most.',
      'Offer seven nine four six for urgent calls.',
    ];
    for (const text of texts) {
      const result = JSON.stringify(checkShareLesson({ ...STYLE_NOTE, text }, ctx)).toLowerCase();
      for (const secret of ['halvorsen', 'gutters', 'seven', 'storm']) expect(result).not.toContain(secret);
    }
  });

  it('passes a clean lesson of each kind against an index of unrelated data', () => {
    for (const lesson of CLEAN) expect(checkShareLesson(lesson, ctx)).toEqual({ ok: true, lesson });
  });
});

describe('fail-closed (S23.12)', () => {
  const broken: ShareCheckContext = { scanRules, privateIndex: { ok: false, reason: 'store_error' } };

  it('refuses every lesson when the index could not be built', () => {
    for (const lesson of CLEAN)
      expect(checkShareLesson(lesson, broken)).toEqual({
        ok: false,
        refused: [{ layer: 'private', field: 'lesson', rule: 'no_index' }],
      });
  });

  it('refuses every lesson file when the index could not be built', () => {
    const file = { format: LESSON_FORMAT, share_id: '0123456789abcdef', lessons: [STYLE_NOTE] };
    const result = checkShareFile(file, broken);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refused).toContainEqual({ lesson: 0, layer: 'private', field: 'lesson', rule: 'no_index' });
  });

  it('runs on the repository side without an index, as before', () => {
    const repo: CheckContext = { scanRules };
    expect(checkLesson({ ...STYLE_NOTE, text: 'Tell them that halvorsen will call back.' }, repo).ok).toBe(true);
    const file = { format: LESSON_FORMAT, share_id: '0123456789abcdef', lessons: [STYLE_NOTE] };
    expect(checkLessonFile(file, repo).ok).toBe(true);
  });
});
