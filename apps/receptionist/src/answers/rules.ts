// The `response_rules.answers` block (memory and rules plan 4.6): from which public knowledge the
// receptionist may answer a caller, how much of it at once, and what it must never say. Pure: it
// reads and writes nothing. What a change lets a caller hear that they could not hear before is
// worked out here, so the approval and the settings service decide it the same way (D41).
import { z } from 'zod';

export const ANSWERS_BLOCK = 'answers';
export const ANSWERS_VERSION = 1;

/** The public entry kinds answers may come from; a public `policy` entry is heard as `info`. */
export const ANSWER_SOURCES = ['faq', 'offer', 'info'] as const;
export type AnswerSource = (typeof ANSWER_SOURCES)[number];

export const WHEN_UNKNOWN = ['take_message', 'say_unknown'] as const;
export type WhenUnknown = (typeof WHEN_UNKNOWN)[number];

export const MAX_ENTRIES_PER_TURN = 5;
export const NEVER_SAY_MAX = 50;
export const NEVER_SAY_MAX_CHARS = 200;
/** A shorter phrase would refuse nearly every reply. */
export const NEVER_SAY_MIN_CHARS = 3;

/** How a phrase is compared: case and runs of white space do not make it a different one. */
const folded = (phrase: string): string => phrase.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

/** The word that stands for an empty list where a list is typed. */
export const EMPTY_LIST = 'none';

/** A list as it is, or one typed line split at `separator`; `none` and nothing are the empty list. */
export const listFrom = (separator: ',' | ';') => (value: unknown) =>
  typeof value !== 'string'
    ? value
    : value.trim() === EMPTY_LIST
      ? []
      : value
          .split(separator)
          .map((item) => item.trim())
          .filter((item) => item !== '');

export const neverSayPhrase = z
  .string()
  .trim()
  .max(NEVER_SAY_MAX_CHARS, `a never-say phrase is at most ${NEVER_SAY_MAX_CHARS} characters`)
  .regex(/^[^\p{Cc};]*$/u, 'a never-say phrase is one line of text with no ";"')
  .refine(
    (phrase) => phrase.replace(/[^\p{L}\p{N}]/gu, '').length >= NEVER_SAY_MIN_CHARS,
    `a never-say phrase has at least ${NEVER_SAY_MIN_CHARS} letters or digits`,
  );

export const answerSources = z
  .array(z.enum(ANSWER_SOURCES, { error: () => `sources are ${ANSWER_SOURCES.join(', ')}` }))
  .refine((kinds) => new Set(kinds).size === kinds.length, 'sources names each kind once');

export const neverSayList = z
  .array(neverSayPhrase)
  .max(NEVER_SAY_MAX, `never_say holds at most ${NEVER_SAY_MAX} phrases`)
  .refine((phrases) => new Set(phrases.map(folded)).size === phrases.length, 'never_say holds each phrase once');

export const entriesPerTurn = z
  .number()
  .int()
  .min(1, 'max_entries_per_turn is 1 to 5')
  .max(MAX_ENTRIES_PER_TURN, 'max_entries_per_turn is 1 to 5');

export const AnswerRulesSchema = z.strictObject({
  version: z.literal(ANSWERS_VERSION),
  sources: answerSources,
  max_entries_per_turn: entriesPerTurn,
  when_unknown: z.enum(WHEN_UNKNOWN),
  never_say: neverSayList,
});
export type AnswerRules = z.infer<typeof AnswerRulesSchema>;

/** What a new block holds for every key its creator left out. */
export const DEFAULT_ANSWER_RULES: AnswerRules = Object.freeze({
  version: ANSWERS_VERSION,
  sources: [...ANSWER_SOURCES],
  max_entries_per_turn: 3,
  when_unknown: 'take_message',
  never_say: [],
});

/** The block as stored, or undefined when there is none or this build cannot read it: then nothing is answered. */
export function answerRulesOf(responseRules: unknown): AnswerRules | undefined {
  if (typeof responseRules !== 'object' || responseRules === null) return undefined;
  if (!Object.hasOwn(responseRules, ANSWERS_BLOCK)) return undefined;
  const parsed = AnswerRulesSchema.safeParse((responseRules as Record<string, unknown>)[ANSWERS_BLOCK]);
  return parsed.success ? parsed.data : undefined;
}

/** A change of the block: a key left out keeps its value, or its default when there is no block yet. */
export interface AnswerRulesChange {
  sources?: readonly AnswerSource[] | undefined;
  max_entries_per_turn?: number | undefined;
  when_unknown?: WhenUnknown | undefined;
  /** The whole list, in place of the stored one. */
  never_say?: readonly string[] | undefined;
  never_say_add?: string | undefined;
  never_say_remove?: string | undefined;
}

/** The block after `change`. The caller validates it; a phrase to remove that is not there changes nothing. */
export function changedAnswerRules(before: AnswerRules | undefined, change: AnswerRulesChange): AnswerRules {
  const base = before ?? DEFAULT_ANSWER_RULES;
  let phrases = [...(change.never_say ?? base.never_say)];
  const { never_say_add: added, never_say_remove: removed } = change;
  if (removed !== undefined) phrases = phrases.filter((phrase) => folded(phrase) !== folded(removed));
  if (added !== undefined && !phrases.some((phrase) => folded(phrase) === folded(added))) phrases.push(added);
  return {
    version: ANSWERS_VERSION,
    // One order, so the same kinds in another order are the same block.
    sources: ANSWER_SOURCES.filter((kind) => (change.sources ?? base.sources).includes(kind)),
    max_entries_per_turn: change.max_entries_per_turn ?? base.max_entries_per_turn,
    when_unknown: change.when_unknown ?? base.when_unknown,
    never_say: phrases,
  };
}

/** What `after` lets a caller hear that `before` did not, one line each; empty when it only narrows. */
export function widenedAnswers(before: AnswerRules | undefined, after: AnswerRules): string[] {
  const lines: string[] = [];
  if (before === undefined) {
    const kinds = after.sources.length === 0 ? 'no kind yet' : after.sources.join(', ');
    lines.push(`Callers' questions may be answered from public knowledge (${kinds}).`);
    return lines;
  }
  const added = after.sources.filter((kind) => !before.sources.includes(kind));
  if (added.length > 0) lines.push(`Answers may also come from: ${added.join(', ')}.`);
  if (after.max_entries_per_turn > before.max_entries_per_turn) {
    lines.push(`Up to ${after.max_entries_per_turn} entries per question, not ${before.max_entries_per_turn}.`);
  }
  const kept = new Set(after.never_say.map(folded));
  const dropped = before.never_say.filter((phrase) => !kept.has(folded(phrase)));
  if (dropped.length > 0) {
    lines.push(`No longer on the never-say list: ${dropped.map((phrase) => JSON.stringify(phrase)).join(', ')}.`);
  }
  return lines;
}
