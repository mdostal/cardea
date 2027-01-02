// The shared lesson checker (s23-lesson-format, docs/plan.md section 3.3 of cardea-s23-improve-for-others). Code,
// never a model, decides whether a lesson may leave an install, and nothing overrides a refusal. Cardea runs it before
// a share; scripts/lesson-check.mjs runs it on lesson files in the repository. Layers, all in code:
//   1. shape: one line, letters, spaces and basic punctuation only, no digit run of 3 or more (also with spaces, dots
//      or dashes between, or spelled out), no at sign, no URL, no host, no brace that is not one of the placeholders;
//   2. the rule table of the repository's personal-data scan (scripts/scan-rules.mjs) on every text field;
//   3. the install's own private data (s23-private-index, private-index.ts): a word, a run of 4 words or a number the
//      install stored. Only Cardea has an install, so only `checkShareLesson` and `checkShareFile` run it, and they
//      need an index: one that could not be built refuses every lesson (no_index);
//   4. a capitalized word that does not start a sentence and is not a product word: a name nobody stored.
// Layer 4 does not exempt common words
// (grill G5: "Rose" mid-sentence is refused); a name that starts a sentence passes it, a known limit that layer 3 and
// the person reading every byte cover. A refusal names the layer, the field and the rule, never the matched text.
import {
  type Lesson,
  type LessonFile,
  type LessonFileResult,
  type LessonResult,
  PLACEHOLDERS,
  parseLesson,
  parseLessonFile,
  type Refusal,
  textFields,
} from './lesson.js';
import { acrossRefusals, type PrivateIndexResult, privateRefusals } from './private-index.js';

export type { Refusal } from './lesson.js';

/** One rule of the scan's rule table: a name and a test on one line. */
export interface ScanRule {
  name: string;
  test(line: string): boolean;
}

export interface CheckContext {
  /** The rule table of scripts/scan-rules.mjs (see rule-table.ts). Without one every lesson is refused. */
  scanRules: readonly ScanRule[];
  /** The install's private index (layer 3). The repository side has none; a share always has one, see below. */
  privateIndex?: PrivateIndexResult;
}

/** The context of a share from an install: layer 3 cannot be left out. */
export type ShareCheckContext = CheckContext & { privateIndex: PrivateIndexResult };

const NO_INDEX: Refusal = { layer: 'private', field: 'lesson', rule: 'no_index' };

const PLACEHOLDER = new RegExp(`\\{(?:${PLACEHOLDERS.join('|')})\\}`, 'g');

/** Letters (with their accents), digits, the space and basic punctuation; braces are judged by `brace`. */
const ALLOWED = /^[\p{L}\p{M}\d ,.;:!?'’"“”()\-–—{}]*$/u;
const SPELLED_DIGIT = '(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)';
const TLD = '(?:com|net|org|io|co|uk|de|ai|app|dev|biz|info|us|eu)';

/** The shape rules, in report order. Each takes the field's text with the placeholders still in. */
const SHAPE_RULES: readonly { rule: string; hits: (text: string) => boolean }[] = [
  { rule: 'one_line', hits: (text) => /[\r\n\p{Zl}\p{Zp}]/u.test(text) },
  { rule: 'digits', hits: (text) => /\d(?:[\s().,–—-]*\d){2,}/.test(text) },
  {
    rule: 'spelled_digits',
    hits: (text) => new RegExp(`\\b${SPELLED_DIGIT}(?:[\\s,–—-]+${SPELLED_DIGIT}){2,}\\b`, 'iu').test(text),
  },
  { rule: 'at_sign', hits: (text) => /[@＠]/.test(text) },
  { rule: 'url', hits: (text) => /:\/\/|\bwww\b/i.test(text) },
  {
    rule: 'host',
    hits: (text) =>
      /\p{L}\.\p{L}/u.test(text) || /\s\.\p{L}/u.test(text) || new RegExp(`\\bdot\\s+${TLD}\\b`, 'i').test(text),
  },
  { rule: 'brace', hits: (text) => /[{}]/.test(text.replace(PLACEHOLDER, '')) },
  { rule: 'characters', hits: (text) => !ALLOWED.test(text) },
];

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
/** The capitalized words that may stand anywhere: the product's name, the pronoun I, OK, weekdays and months. */
const PRODUCT_WORDS = new Set(['Cardea', 'I', 'OK', ...WEEKDAYS, ...MONTHS]);
/** Endings dropped before a word is looked up: a possessive, a contraction of I. */
const ENDING = /(?:['’](?:s|m|ll|d|ve|re))$/;

/** True when a word that does not start a sentence starts with a capital letter and is not a product word. */
function holdsUnknownName(text: string): boolean {
  // All six placeholders are lowercase. Keep them in place so sentence offsets stay exact.
  const words = text.matchAll(/[\p{L}\p{M}][\p{L}\p{M}'’-]*/gu);
  for (const match of words) {
    const word = match[0];
    if (!/^\p{Lu}/u.test(word)) continue;
    const before = text.slice(0, match.index).replace(/[\s"“”'’(]+$/u, '');
    if (before === '' || /[.!?:]$/.test(before)) continue;
    if (!PRODUCT_WORDS.has(word.replace(ENDING, ''))) return true;
  }
  return false;
}

/** The refusals of one text field, layer by layer, each rule once. */
function fieldRefusals(field: string, raw: string, ctx: CheckContext): Refusal[] {
  const text = raw.normalize('NFC');
  const refused: Refusal[] = [];
  for (const { rule, hits } of SHAPE_RULES) if (hits(text)) refused.push({ layer: 'shape', field, rule });
  for (const rule of ctx.scanRules) {
    if (text.split(/\r\n|[\r\n\p{Zl}\p{Zp}]/u).some((line) => rule.test(line)))
      refused.push({ layer: 'scan', field, rule: rule.name });
  }
  if (ctx.privateIndex?.ok) refused.push(...privateRefusals(field, text, ctx.privateIndex.index));
  if (holdsUnknownName(text)) refused.push({ layer: 'proper_noun', field, rule: 'capitalized_word' });
  return refused;
}

function checkParsed(lesson: Lesson, ctx: CheckContext): Refusal[] {
  if (ctx.privateIndex && !ctx.privateIndex.ok) return [NO_INDEX];
  if (ctx.scanRules.length === 0) return [{ layer: 'scan', field: 'lesson', rule: 'no_rule_table' }];
  return textFields(lesson).flatMap(({ field, text }) => fieldRefusals(field, text, ctx));
}

/** Whether `value` is a lesson that may leave: `{ ok, lesson }`, or every reason it may not. */
export function checkLesson(value: unknown, ctx: CheckContext): LessonResult {
  const parsed = parseLesson(value);
  if (!parsed.ok) return parsed;
  const refused = checkParsed(parsed.lesson, ctx);
  return refused.length === 0 ? parsed : { ok: false, refused };
}

/** Whether every lesson of a lesson file may leave; a refusal names the lesson it is in. */
export function checkLessonFile(value: unknown, ctx: CheckContext): LessonFileResult {
  const parsed = parseLessonFile(value);
  if (!parsed.ok) return parsed;
  const refused: Refusal[] = parsed.file.lessons.flatMap((lesson, index) =>
    checkParsed(lesson, ctx).map((r) => ({ lesson: index, ...r })),
  );
  if (ctx.privateIndex?.ok) {
    const texts = parsed.file.lessons.flatMap((lesson) => textFields(lesson).map(({ text }) => text.normalize('NFC')));
    refused.push(...acrossRefusals(texts, ctx.privateIndex.index));
  }
  return refused.length === 0 ? parsed : { ok: false, refused };
}

/** `checkLesson` for a share from an install: with layer 3, or refused when the index could not be built. */
export function checkShareLesson(value: unknown, ctx: ShareCheckContext): LessonResult {
  return checkLesson(value, ctx);
}

/** `checkLessonFile` for a share from an install: with layer 3, or refused when the index could not be built. */
export function checkShareFile(value: unknown, ctx: ShareCheckContext): LessonFileResult {
  return checkLessonFile(value, ctx);
}

export type { LessonFile };
