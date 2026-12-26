// The lesson record of "improve for others" (s23-lesson-format, docs/plan.md section 3.1 of
// cardea-s23-improve-for-others). A lesson is one of four closed records that may only point at something Cardea
// ships: a sentence of the fixed rules, a screening question kind, the default style notes, or a code measure of the
// scorecard. There is no free-form field. Every text field is one line, capped, and may use only the six
// placeholders; lesson-check.ts decides whether the text may leave. Besides its text a lesson carries numbers and
// enums only, and a lesson file carries a random share id made fresh for each share, so two shares cannot be linked.
import { randomBytes } from 'node:crypto';
import { parse, stringify } from 'yaml';
import { z } from 'zod';

export const LESSON_FORMAT = 'cardea-lesson/1';

/** The only placeholders a lesson's text may hold, each written `{name}`. */
export const PLACEHOLDERS = ['caller', 'company', 'operator', 'assistant', 'day', 'time'] as const;

export const LESSON_KINDS = ['rule_wording', 'question_pattern', 'style_note', 'scoring_correction'] as const;
export type LessonKind = (typeof LESSON_KINDS)[number];

/** The screening question kinds a `question_pattern` may point at. */
export const QUESTION_KINDS = ['purpose', 'timing', 'budget', 'who', 'other'] as const;

/** The phrase patterns of apps/receptionist/src/calls/judge-facts.ts a `scoring_correction` may point at. */
export const SCORING_MEASURES = ['GOODBYE', 'END_REQUEST', 'NO_ANSWER', 'THANKS', 'OFFER', 'READ_BACK'] as const;

/**
 * The areas of the scorecard, as in `JUDGE_AREAS` of apps/receptionist/src/calls/judge-facts.ts (a test keeps them
 * equal). Written out so the checker imports no engine and scripts/lesson-check.mjs runs on its source unbuilt.
 */
export const LESSON_AREAS = [
  'answering',
  'moving_on',
  'hearing_speed',
  'notes',
  'opening',
  'showing',
  'ending',
  'manner',
] as const;

export const SCORING_DIRECTIONS = ['too_harsh', 'too_lenient'] as const;

export const LESSON_CAPS = Object.freeze({
  /** A replacement sentence of the fixed rules. */
  rule: 300,
  /** A question wording. */
  question: 160,
  /** A style note: the same cap as `improve.style_notes`. */
  note: 160,
  /** A phrase to add to a measure. */
  phrase: 40,
  /** Lessons in one share, so its prefilled issue link stays short. */
  lessons: 5,
  /** The highest sentence index of the fixed rules a lesson may name. */
  sentence: 999,
  /** The most scored calls a lesson may say it held for. */
  heldCalls: 100_000,
});

/** A release version of Cardea, without a build hash (grill G4). */
const CARDEA_VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}(?:-[a-z]+\.\d{1,3})?$/;
/** `RULES_VERSION` of apps/receptionist/src/screening/rules-text.ts with its suffixes. */
const RULES_VERSION = /^cardea-screening-rules\/\d{1,3}(?:\+[a-z]+(?:-[a-z]+)*\/\d{1,3})*$/;
const SHARE_ID = /^[0-9a-f]{16}$/;

const text = (max: number) => z.string().min(1).max(max);
const score = z.number().int().min(0).max(100);

const common = {
  language: z.literal('en'),
  area: z.enum(LESSON_AREAS),
  score_before: score,
  score_after: score,
  held_calls: z.number().int().min(0).max(LESSON_CAPS.heldCalls),
  adversarial_passed: z.boolean(),
  cardea_version: z.string().max(24).regex(CARDEA_VERSION),
  rules_version: z.string().max(200).regex(RULES_VERSION),
};

const ruleWording = z.strictObject({
  kind: z.literal('rule_wording'),
  ...common,
  /** The index of the sentence it replaces, in the fixed rules of `rules_version`. */
  sentence: z.number().int().min(0).max(LESSON_CAPS.sentence),
  text: text(LESSON_CAPS.rule),
});

const questionPattern = z.strictObject({
  kind: z.literal('question_pattern'),
  ...common,
  question: z.enum(QUESTION_KINDS),
  text: text(LESSON_CAPS.question),
});

const styleNote = z.strictObject({
  kind: z.literal('style_note'),
  ...common,
  text: text(LESSON_CAPS.note),
});

const scoringCorrection = z.strictObject({
  kind: z.literal('scoring_correction'),
  ...common,
  measure: z.enum(SCORING_MEASURES),
  /** A phrase to add to the measure, or else a direction with no text; never both. */
  phrase: text(LESSON_CAPS.phrase).optional(),
  direction: z.enum(SCORING_DIRECTIONS).optional(),
});

export const lessonSchema = z
  .discriminatedUnion('kind', [ruleWording, questionPattern, styleNote, scoringCorrection])
  .superRefine((lesson, ctx) => {
    if (lesson.kind === 'scoring_correction' && (lesson.phrase === undefined) === (lesson.direction === undefined))
      ctx.addIssue({ code: 'custom', path: ['phrase'], message: 'phrase_or_direction' });
  });

export type Lesson = z.infer<typeof lessonSchema>;

const lessonFileEnvelope = z.strictObject({
  format: z.literal(LESSON_FORMAT),
  share_id: z.string().regex(SHARE_ID),
  lessons: z.array(z.unknown()).min(1).max(LESSON_CAPS.lessons),
});

export interface LessonFile {
  format: typeof LESSON_FORMAT;
  share_id: string;
  lessons: Lesson[];
}

/**
 * Why a lesson may not leave: the layer of the check, the field and the rule. It never holds the refused text, so a
 * refusal can be shown, logged and audited.
 */
export interface Refusal {
  /** The lesson in a file it is about, counting from 0. */
  lesson?: number;
  layer: 'record' | 'shape' | 'scan' | 'private' | 'proper_noun';
  field: string;
  rule: string;
}

/** A refusal in words: the lesson, the layer, the field and the rule, never the text. */
export const refusalLine = (r: Refusal) =>
  `${r.lesson === undefined ? '' : `lesson ${r.lesson + 1}: `}${r.layer} check, field ${r.field}, rule ${r.rule}`;

export type LessonResult = { ok: true; lesson: Lesson } | { ok: false; refused: Refusal[] };
export type LessonFileResult = { ok: true; file: LessonFile } | { ok: false; refused: Refusal[] };

const KNOWN_FIELDS = new Set<string>([
  ...Object.keys(ruleWording.shape),
  ...Object.keys(questionPattern.shape),
  ...Object.keys(scoringCorrection.shape),
  ...Object.keys(lessonFileEnvelope.shape),
]);

/** The refusals of a failed parse: only known field names and the issue code, never a value or an unknown key. */
function recordRefusals(issues: readonly z.core.$ZodIssue[], whole: string): Refusal[] {
  const seen = new Map<string, Refusal>();
  for (const issue of issues) {
    const key = issue.path[0];
    const field = typeof key === 'string' && KNOWN_FIELDS.has(key) && issue.code !== 'unrecognized_keys' ? key : whole;
    const rule = issue.code === 'custom' ? issue.message : issue.code;
    seen.set(`${field} ${rule}`, { layer: 'record', field, rule });
  }
  return [...seen.values()];
}

/** The value as a lesson, or why it is not one. */
export function parseLesson(value: unknown): LessonResult {
  const parsed = lessonSchema.safeParse(value);
  return parsed.success
    ? { ok: true, lesson: parsed.data }
    : { ok: false, refused: recordRefusals(parsed.error.issues, 'lesson') };
}

/** The value as a lesson file, or why it is not one; a refusal of one lesson names it. */
export function parseLessonFile(value: unknown): LessonFileResult {
  const envelope = lessonFileEnvelope.safeParse(value);
  if (!envelope.success) return { ok: false, refused: recordRefusals(envelope.error.issues, 'file') };
  const lessons: Lesson[] = [];
  const refused: Refusal[] = [];
  envelope.data.lessons.forEach((item, index) => {
    const result = parseLesson(item);
    if (result.ok) lessons.push(result.lesson);
    else refused.push(...result.refused.map((r) => ({ lesson: index, ...r })));
  });
  if (refused.length > 0) return { ok: false, refused };
  return { ok: true, file: { format: LESSON_FORMAT, share_id: envelope.data.share_id, lessons } };
}

/** A fresh random share id, stored nowhere else. */
export function newShareId(): string {
  return randomBytes(8).toString('hex');
}

/** The text fields of a lesson, the only fields the checker reads words from. */
export function textFields(lesson: Lesson): { field: string; text: string }[] {
  if (lesson.kind !== 'scoring_correction') return [{ field: 'text', text: lesson.text }];
  return lesson.phrase === undefined ? [] : [{ field: 'phrase', text: lesson.phrase }];
}

/** The order fields are written in, so the same lesson always gives the same bytes. */
const FIELD_ORDER = [
  'kind',
  'language',
  'area',
  'score_before',
  'score_after',
  'held_calls',
  'adversarial_passed',
  'cardea_version',
  'rules_version',
  'sentence',
  'question',
  'measure',
  'direction',
  'phrase',
  'text',
];

function ordered(lesson: Lesson): Record<string, unknown> {
  const fields = lesson as Record<string, unknown>;
  return Object.fromEntries(FIELD_ORDER.filter((key) => fields[key] !== undefined).map((key) => [key, fields[key]]));
}

/** The YAML text of a lesson file, the same bytes for the same file. */
export function lessonFileText(file: LessonFile): string {
  return stringify(
    { format: file.format, share_id: file.share_id, lessons: file.lessons.map(ordered) },
    { lineWidth: 0 },
  );
}

/** A lesson file read from its YAML text, or why it is not one. */
export function parseLessonFileText(source: string): LessonFileResult {
  let value: unknown;
  try {
    value = parse(source, { maxAliasCount: 0 });
  } catch {
    return { ok: false, refused: [{ layer: 'record', field: 'file', rule: 'yaml' }] };
  }
  return parseLessonFile(value);
}
