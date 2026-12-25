// The lesson record (s23-lesson-format, S23.1 to S23.3): four closed kinds, nothing free-form.
import { describe, expect, it } from 'vitest';
import { JUDGE_AREAS } from '../../src/calls/judge-facts.js';
import {
  LESSON_AREAS,
  LESSON_CAPS,
  LESSON_FORMAT,
  type LessonFile,
  lessonFileText,
  newShareId,
  parseLesson,
  parseLessonFile,
  parseLessonFileText,
} from '../../src/share/lesson.js';
import { CLEAN, QUESTION_PATTERN, RULE_WORDING, SCORING_DIRECTION, SCORING_PHRASE, STYLE_NOTE } from './fixtures.js';

const fieldsOf = (value: unknown) => {
  const result = parseLesson(value);
  return result.ok ? [] : result.refused.map((r) => r.field);
};

describe('the lesson record (S23.1)', () => {
  it('names the areas of the scorecard', () => {
    expect([...LESSON_AREAS]).toEqual([...JUDGE_AREAS]);
  });

  it('parses a lesson of each of the four kinds', () => {
    for (const lesson of CLEAN) expect(parseLesson(lesson)).toEqual({ ok: true, lesson });
  });

  it('refuses an extra field and a free-form notes field', () => {
    expect(fieldsOf({ ...STYLE_NOTE, extra: 'x' })).toEqual(['lesson']);
    expect(fieldsOf({ ...RULE_WORDING, notes: 'from the call with the dentist' })).toEqual(['lesson']);
  });

  it('refuses an unknown kind', () => {
    expect(fieldsOf({ ...STYLE_NOTE, kind: 'persona_offer' })).toEqual(['kind']);
  });

  it('refuses a text over its cap, and an empty text', () => {
    expect(fieldsOf({ ...RULE_WORDING, text: 'a'.repeat(LESSON_CAPS.rule + 1) })).toEqual(['text']);
    expect(fieldsOf({ ...QUESTION_PATTERN, text: 'a'.repeat(LESSON_CAPS.question + 1) })).toEqual(['text']);
    expect(fieldsOf({ ...STYLE_NOTE, text: 'a'.repeat(LESSON_CAPS.note + 1) })).toEqual(['text']);
    expect(fieldsOf({ ...SCORING_PHRASE, phrase: 'a'.repeat(LESSON_CAPS.phrase + 1) })).toEqual(['phrase']);
    expect(fieldsOf({ ...STYLE_NOTE, text: '' })).toEqual(['text']);
    expect(parseLesson({ ...RULE_WORDING, text: 'a'.repeat(LESSON_CAPS.rule) }).ok).toBe(true);
  });

  it('refuses a score outside 0 to 100, a language other than en, and an unknown area or question', () => {
    expect(fieldsOf({ ...STYLE_NOTE, score_after: 101 })).toEqual(['score_after']);
    expect(fieldsOf({ ...STYLE_NOTE, score_before: -1 })).toEqual(['score_before']);
    expect(fieldsOf({ ...STYLE_NOTE, score_before: 50.5 })).toEqual(['score_before']);
    expect(fieldsOf({ ...STYLE_NOTE, language: 'de' })).toEqual(['language']);
    expect(fieldsOf({ ...STYLE_NOTE, area: 'charm' })).toEqual(['area']);
    expect(fieldsOf({ ...QUESTION_PATTERN, question: 'account' })).toEqual(['question']);
  });

  it('refuses a version that is not a release version or a rules version', () => {
    expect(fieldsOf({ ...STYLE_NOTE, cardea_version: '0.4.0+abc1234' })).toEqual(['cardea_version']);
    expect(fieldsOf({ ...STYLE_NOTE, rules_version: 'my rules' })).toEqual(['rules_version']);
    expect(parseLesson({ ...STYLE_NOTE, rules_version: 'cardea-screening-rules/9+answers/2+booking/4' }).ok).toBe(true);
    expect(parseLesson({ ...STYLE_NOTE, cardea_version: '0.1.0-dev.0' }).ok).toBe(true);
  });

  it('refuses a value that is not an object', () => {
    expect(fieldsOf('style_note')).toEqual(['lesson']);
    expect(fieldsOf(null)).toEqual(['lesson']);
  });

  it('never echoes the refused input in a refusal', () => {
    const result = parseLesson({ ...RULE_WORDING, Halvorsen: 'Halvorsen', kind: 'Halvorsen' });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(/Halvorsen/);
  });
});

describe('a scoring correction (S23.2)', () => {
  it('carries a phrase or a direction', () => {
    expect(parseLesson(SCORING_PHRASE).ok).toBe(true);
    expect(parseLesson(SCORING_DIRECTION).ok).toBe(true);
    expect(parseLesson({ ...SCORING_DIRECTION, direction: 'too_lenient' }).ok).toBe(true);
  });

  it('never both and never neither', () => {
    expect(fieldsOf({ ...SCORING_PHRASE, direction: 'too_harsh' })).toEqual(['phrase']);
    const { phrase: _phrase, ...neither } = SCORING_PHRASE;
    expect(fieldsOf(neither)).toEqual(['phrase']);
  });

  it('points at a code measure of judge-facts and nothing else', () => {
    expect(fieldsOf({ ...SCORING_PHRASE, measure: 'HELLO' })).toEqual(['measure']);
    expect(fieldsOf({ ...SCORING_DIRECTION, direction: 'wrong' })).toEqual(['direction']);
  });
});

describe('the lesson file (S23.3)', () => {
  const file: LessonFile = {
    format: LESSON_FORMAT,
    share_id: 'a1b2c3d4e5f60718',
    lessons: [STYLE_NOTE, SCORING_DIRECTION],
  };

  it('holds a format, a share id and 1 to 5 lessons', () => {
    expect(parseLessonFile(file).ok).toBe(true);
    const refused = (value: unknown) => {
      const result = parseLessonFile(value);
      return result.ok ? [] : result.refused.map((r) => r.field);
    };
    expect(refused({ ...file, lessons: [] })).toEqual(['lessons']);
    expect(refused({ ...file, lessons: Array(LESSON_CAPS.lessons + 1).fill(STYLE_NOTE) })).toEqual(['lessons']);
    expect(refused({ ...file, share_id: 'install-7' })).toEqual(['share_id']);
    expect(refused({ ...file, format: 'cardea-lesson/0' })).toEqual(['format']);
    expect(refused({ ...file, install: 'x' })).toEqual(['file']);
  });

  it('names the lesson a refusal is in', () => {
    const result = parseLessonFile({ ...file, lessons: [STYLE_NOTE, { ...STYLE_NOTE, area: 'charm' }] });
    expect(result).toEqual({ ok: false, refused: [expect.objectContaining({ lesson: 1, field: 'area' })] });
  });

  it('makes a fresh share id each time', () => {
    const ids = new Set(Array.from({ length: 50 }, () => newShareId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{16}$/);
  });

  it('writes YAML text that parses back to the same file, the same way each time', () => {
    const text = lessonFileText(file);
    expect(text.startsWith(`format: ${LESSON_FORMAT}\nshare_id: a1b2c3d4e5f60718\nlessons:\n`)).toBe(true);
    expect(parseLessonFileText(text)).toEqual({ ok: true, file });
    expect(lessonFileText({ ...file, lessons: [{ ...STYLE_NOTE }, { ...SCORING_DIRECTION }] })).toBe(text);
  });

  it('refuses text that is not YAML, without echoing it', () => {
    const result = parseLessonFileText('lessons: [Halvorsen');
    expect(result).toEqual({ ok: false, refused: [{ layer: 'record', field: 'file', rule: 'yaml' }] });
  });
});
