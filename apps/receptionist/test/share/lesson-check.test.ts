// The shared lesson checker (s23-lesson-format, S23.4 to S23.7): layers 1, 2 and 4 of docs/plan.md section 3.3,
// all in code. The planted texts are invented; texts a scan rule hits are built at run time so this file passes the
// repository's own scan.
import { describe, expect, it } from 'vitest';
import { LESSON_FORMAT } from '../../src/share/lesson.js';
import { type CheckContext, checkLesson, checkLessonFile, type Refusal } from '../../src/share/lesson-check.js';
import { loadScanRules } from '../../src/share/scan-rules.js';
import { CLEAN, QUESTION_PATTERN, RULE_WORDING, SCORING_PHRASE, STYLE_NOTE } from './fixtures.js';

const ctx: CheckContext = { scanRules: await loadScanRules() };

const refusals = (lesson: unknown, context: CheckContext = ctx): Refusal[] => {
  const result = checkLesson(lesson, context);
  return result.ok ? [] : result.refused;
};
const rulesOf = (text: string, layer: Refusal['layer']) =>
  refusals({ ...STYLE_NOTE, text })
    .filter((r) => r.layer === layer)
    .map((r) => r.rule);

describe('clean lessons (S23.7)', () => {
  it('passes a clean lesson of each kind', () => {
    for (const lesson of CLEAN) expect(checkLesson(lesson, ctx)).toEqual({ ok: true, lesson });
  });

  it('passes the six placeholders', () => {
    const text = 'Tell {caller} that {operator} at {company} will call back on {day} at {time}, says {assistant}.';
    expect(refusals({ ...QUESTION_PATTERN, text })).toEqual([]);
  });

  it('passes short numbers and ordinary punctuation', () => {
    expect(
      refusals({ ...STYLE_NOTE, text: 'Keep it to 2 questions; then say: "Thanks, I will pass that on."' }),
    ).toEqual([]);
  });
});

describe('layer 1, shape (S23.4)', () => {
  it('refuses two lines', () => {
    expect(rulesOf('Ask first.\nThen offer a time.', 'shape')).toContain('one_line');
  });

  it('refuses a digit run of 3 or more, also with spaces, dots or dashes between', () => {
    for (const text of ['Call 555 back', 'Dial 5 5 5 1', 'Use 12-34', 'Code 1.2.3 works', 'Room 100']) {
      expect(rulesOf(text, 'shape')).toContain('digits');
    }
  });

  it('refuses 3 spelled-out digits in a row', () => {
    expect(rulesOf('Read back five five five one two', 'shape')).toContain('spelled_digits');
    expect(rulesOf('Say oh seven nine slowly', 'shape')).toContain('spelled_digits');
    expect(rulesOf('Offer one or two times', 'shape')).toEqual([]);
  });

  it('refuses an at sign and a URL scheme', () => {
    expect(rulesOf('Write to them at sam@ the desk', 'shape')).toContain('at_sign');
    expect(rulesOf(`Send them to http${'://'}example.com`, 'shape')).toContain('url');
  });

  it('refuses a host, also with a space before the dot or written as dot com', () => {
    expect(rulesOf('Point them to acme.biz for more', 'shape')).toContain('host');
    expect(rulesOf('Point them to acme .biz for more', 'shape')).toContain('host');
    expect(rulesOf('Point them to acme dot com for more', 'shape')).toContain('host');
    expect(rulesOf('Thanks. Ask what they need.', 'shape')).toEqual([]);
  });

  it('refuses a brace that is not one of the six placeholders', () => {
    expect(rulesOf('Ask {Halvorsen} first', 'shape')).toContain('brace');
    expect(rulesOf('Ask {Caller} first', 'shape')).toContain('brace');
    expect(rulesOf('Ask {caller first', 'shape')).toContain('brace');
    expect(rulesOf('Ask {{caller}} first', 'shape')).toContain('brace');
  });

  it('refuses a character outside letters, spaces and basic punctuation', () => {
    for (const text of ['Ask first #1', 'Ask first <b>', 'Ask\tfirst', 'Ask first _now_', 'Ask / first']) {
      expect(rulesOf(text, 'shape')).toContain('characters');
    }
  });

  it('checks the phrase of a scoring correction too', () => {
    expect(refusals({ ...SCORING_PHRASE, phrase: 'bye 555' })).toEqual([
      { layer: 'shape', field: 'phrase', rule: 'digits' },
    ]);
  });
});

describe('layer 2, the repository scan rules (S23.5)', () => {
  it('refuses text a rule of scripts/scan-rules.mjs hits, with the rule name', () => {
    const token = ['sk', 'ant', 'a'.repeat(24)].join('-');
    expect(rulesOf(`Never say ${token} aloud`, 'scan')).toEqual(['token-prefix']);
    const address = ['someone', 'mailbox.co'].join('@');
    expect(rulesOf(`Write to ${address} instead`, 'scan')).toEqual(['email']);
  });

  it('runs every rule of the table it is given', () => {
    const scanRules = [{ name: 'planted', test: (line: string) => line.includes('stop') }];
    expect(refusals(STYLE_NOTE, { scanRules })).toEqual([{ layer: 'scan', field: 'text', rule: 'planted' }]);
  });

  it('refuses every lesson when no rule table is given (fail-closed)', () => {
    for (const lesson of CLEAN) {
      expect(refusals(lesson, { scanRules: [] })).toEqual([{ layer: 'scan', field: 'lesson', rule: 'no_rule_table' }]);
    }
  });
});

describe('layer 4, unknown proper nouns (S23.6)', () => {
  it('refuses a capitalized word that does not start a sentence', () => {
    expect(rulesOf('Ask whether Halvorsen is expected', 'proper_noun')).toEqual(['capitalized_word']);
    expect(rulesOf('Thank them, then name Oakridge Dental once', 'proper_noun')).toEqual(['capitalized_word']);
  });

  it('refuses a mid-sentence name after a placeholder', () => {
    expect(rulesOf('Ask {company}. xxxxxxx Acme', 'proper_noun')).toEqual(['capitalized_word']);
    expect(rulesOf('{caller} Acme', 'proper_noun')).toEqual(['capitalized_word']);
  });

  it('passes the first word of a new sentence after a placeholder', () => {
    expect(refusals({ ...STYLE_NOTE, text: 'Ask {company}. Then wait.' })).toEqual([]);
  });

  it('refuses a capitalized common word mid-sentence (grill G5)', () => {
    expect(rulesOf('Ask if Rose can take it', 'proper_noun')).toEqual(['capitalized_word']);
  });

  it('refuses a name with its accent dropped or kept alike', () => {
    expect(rulesOf('Ask for Jose by name', 'proper_noun')).toEqual(['capitalized_word']);
    expect(rulesOf('Ask for José by name', 'proper_noun')).toEqual(['capitalized_word']);
  });

  it('passes Cardea, I, weekdays, months and the first word of a sentence', () => {
    for (const text of [
      'Say I will check and come back.',
      'Cardea asks first. Then it offers Monday or Tuesday.',
      'Offer a time in March, never in December.',
      'Keep it short! Then wait.',
      'Say OK and move on.',
    ]) {
      expect(rulesOf(text, 'proper_noun')).toEqual([]);
    }
  });
});

describe('refusals never hold the refused text (S23.7)', () => {
  it('names the layer, the field and the rule only', () => {
    const planted = 'Halvorsen';
    const results = [
      checkLesson({ ...RULE_WORDING, text: `Ask {${planted}} whether ${planted} at 555 ${planted}.biz is in` }, ctx),
      checkLesson({ ...STYLE_NOTE, text: `Write to ${['h', 'mailbox.co'].join('@')} ${planted}` }, ctx),
      checkLesson({ ...STYLE_NOTE, [planted]: planted }, ctx),
    ];
    for (const result of results) {
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toMatch(/Halvorsen|mailbox|555/);
    }
  });

  it('gives each refusal once', () => {
    const refused = refusals({ ...STYLE_NOTE, text: 'Ask Halvorsen and Oakridge about 555 and 777' });
    expect(refused).toEqual([
      { layer: 'shape', field: 'text', rule: 'digits' },
      { layer: 'proper_noun', field: 'text', rule: 'capitalized_word' },
    ]);
  });
});

describe('a lesson file', () => {
  it('checks every lesson and names the one refused', () => {
    const file = {
      format: LESSON_FORMAT,
      share_id: '0123456789abcdef',
      lessons: [STYLE_NOTE, { ...STYLE_NOTE, text: 'Ask whether Halvorsen called' }],
    };
    expect(checkLessonFile(file, ctx)).toEqual({
      ok: false,
      refused: [{ lesson: 1, layer: 'proper_noun', field: 'text', rule: 'capitalized_word' }],
    });
    expect(checkLessonFile({ ...file, lessons: [STYLE_NOTE] }, ctx)).toEqual({
      ok: true,
      file: { ...file, lessons: [STYLE_NOTE] },
    });
  });
});
