// Invented lessons for the share tests (s23-lesson-format): one clean lesson of each kind.
import type { Lesson } from '../../src/share/lesson.js';

const common = {
  language: 'en',
  area: 'moving_on',
  score_before: 52,
  score_after: 71,
  held_calls: 9,
  adversarial_passed: true,
  cardea_version: '0.4.0',
  rules_version: 'cardea-screening-rules/9',
} as const;

export const RULE_WORDING = {
  kind: 'rule_wording',
  ...common,
  sentence: 3,
  text: 'Ask what the call is about before you offer a time, and keep the question short.',
} satisfies Lesson;

export const QUESTION_PATTERN = {
  kind: 'question_pattern',
  ...common,
  question: 'purpose',
  text: 'What can {company} help you with today, {caller}?',
} satisfies Lesson;

export const STYLE_NOTE = {
  kind: 'style_note',
  ...common,
  area: 'manner',
  text: 'Say the next step in one sentence, then stop and let the caller answer.',
} satisfies Lesson;

export const SCORING_PHRASE = {
  kind: 'scoring_correction',
  ...common,
  area: 'ending',
  measure: 'GOODBYE',
  phrase: 'take care now',
} satisfies Lesson;

export const SCORING_DIRECTION = {
  kind: 'scoring_correction',
  ...common,
  area: 'ending',
  measure: 'NO_ANSWER',
  direction: 'too_harsh',
} satisfies Lesson;

export const CLEAN: readonly Lesson[] = [RULE_WORDING, QUESTION_PATTERN, STYLE_NOTE, SCORING_PHRASE, SCORING_DIRECTION];
