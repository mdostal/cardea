// The answer rules as operations (memory and rules plan 4.6, 4.12): what a receptionist may answer
// callers from, how much at once, and what it must never say. A change that lets a caller hear more
// (creating the block, another kind of entry, more entries, dropping a never-say phrase) is
// approval-required (D41); any other change is confirmed. Which one a change is depends on what is
// stored, so the settings service decides it: here for the approval, and again as it writes.
import { z } from 'zod';
import {
  ANSWER_SOURCES,
  ANSWERS_BLOCK,
  type AnswerRulesChange,
  answerSources,
  entriesPerTurn,
  neverSayList,
  neverSayPhrase,
  WHEN_UNKNOWN,
} from '../../answers/rules.js';
import { untrusted } from '../../control/untrusted.js';
import { OperationError } from '../registry.js';
import type { ChangeBy, Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';

const NONE = 'none';

/** A list as it is, or one string of the command line split at `separator`; `none` is the empty list. */
const listFrom = (separator: string) => (value: unknown) =>
  typeof value !== 'string'
    ? value
    : value.trim() === NONE
      ? []
      : value
          .split(separator)
          .map((item) => item.trim())
          .filter((item) => item !== '');

const numberFrom = (value: unknown): unknown =>
  typeof value === 'string' && /^\d{1,3}$/.test(value.trim()) ? Number(value) : value;

const showInput = z.strictObject({ slug: slugField });

const showOutput = z.strictObject({
  receptionist: z.string(),
  revision: z.number(),
  level: z.string(),
  may_respond: z.boolean(),
  /** True when all switches are on: callers' questions are answered. */
  answering: z.boolean(),
  answers: z
    .strictObject({
      version: z.number(),
      sources: z.array(z.string()),
      max_entries_per_turn: z.number(),
      when_unknown: z.string(),
      never_say: z.array(untrusted(z.string(), { source: 'operator' })),
    })
    .nullable(),
  next: z.string(),
});

/** What is still off, as the next command; the knowledge itself when nothing is. */
function nextStep(slug: string, rules: { level: string; may_respond: boolean; answers: unknown }): string {
  if (rules.answers === null) return `cardea settings rules set ${slug} answers`;
  if (rules.level !== 'responding') return `cardea settings set ${slug} level responding`;
  if (!rules.may_respond) return `cardea settings set ${slug} response_rules.may_respond true`;
  return `cardea knowledge public ${slug}`;
}

/** Shows the answer rules of one receptionist and the switches that decide whether it answers. */
export const settingsRulesShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'settings.rules.show',
  description:
    'Show the answer rules of a receptionist: from which public knowledge it may answer callers, how many entries at once, what it does when it does not know, what it must never say, and whether answering is on.',
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug }) {
    const result = await ctx.services.showAnswerRules(ctx.home, slug);
    if (!result.ok) throw new OperationError(result.reason);
    const { receptionist, revision, level, may_respond, answering, answers } = result;
    return {
      receptionist,
      revision,
      level,
      may_respond,
      answering,
      answers:
        answers === null ? null : { ...answers, sources: [...answers.sources], never_say: [...answers.never_say] },
      next: nextStep(receptionist, result),
    };
  },
};

const setInput = z.strictObject({
  slug: slugField,
  block: z.literal(ANSWERS_BLOCK, { error: () => `the rule block to set is ${ANSWERS_BLOCK}` }),
  sources: z.preprocess(listFrom(','), answerSources.optional()),
  max_entries_per_turn: z.preprocess(numberFrom, entriesPerTurn.optional()),
  when_unknown: z.enum(WHEN_UNKNOWN, { error: () => `when_unknown is ${WHEN_UNKNOWN.join(' or ')}` }).optional(),
  never_say: z.preprocess(listFrom(';'), neverSayList.optional()),
  never_say_add: neverSayPhrase.optional(),
  never_say_remove: neverSayPhrase.optional(),
});
type SetInput = z.infer<typeof setInput>;

const setOutput = z.strictObject({
  receptionist: z.string(),
  setting: z.string(),
  changed: z.boolean(),
  revision: z.number(),
  next: z.string(),
});

const changeOf = ({ slug: _slug, block: _block, ...change }: SetInput): AnswerRulesChange => change;

const listed = (items: readonly string[]): string => (items.length === 0 ? NONE : items.join(', '));

/** What the call asks for, from its input alone: the approval and the confirmation show it. */
function asked(change: AnswerRulesChange): string {
  const parts: string[] = [];
  const quoted = (phrase: string) => JSON.stringify(phrase);
  if (change.sources !== undefined) parts.push(`answer from ${listed(change.sources)}`);
  if (change.max_entries_per_turn !== undefined) parts.push(`at most ${change.max_entries_per_turn} entries at once`);
  if (change.when_unknown !== undefined) parts.push(`when it does not know: ${change.when_unknown}`);
  if (change.never_say !== undefined) parts.push(`the never-say list becomes ${listed(change.never_say.map(quoted))}`);
  if (change.never_say_add !== undefined) parts.push(`never say ${quoted(change.never_say_add)}`);
  if (change.never_say_remove !== undefined) parts.push(`may say ${quoted(change.never_say_remove)} again`);
  return parts.length === 0 ? `from ${listed(ANSWER_SOURCES)} unless the rules are already set` : parts.join('; ');
}

const changedBy = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
  ...(ctx.client ? { client: ctx.client } : {}),
  ...(ctx.tokenId ? { tokenId: ctx.tokenId } : {}),
  // The registry runs the handler only after the confirmation was given; a widening needs more, below.
  typedConfirmation: true,
});

/** Sets the answer rules of one receptionist. */
export const settingsRulesSetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: 'settings.rules.set',
  description:
    'Set the answer rules of a receptionist (block: answers): sources (faq, offer, info), max_entries_per_turn (1 to 5), when_unknown (take_message or say_unknown), and the phrases it must never say (never_say for the whole list, never_say_add, never_say_remove). What is left out keeps its value. A change that lets callers hear more needs a person to approve it at the terminal: over the API and MCP it creates a pending approval. Any other change needs a confirmation.',
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async approvalRequiredWhen(input, check) {
    const result = await check?.services.previewAnswerRules(check.home, { slug: input.slug, change: changeOf(input) });
    return result?.ok !== true || result.widens.length > 0;
  },
  approvalRequiredWhenLabel:
    'it lets callers hear more: the first answer rules, another source, more entries, or a never-say phrase removed',
  confirm: {
    required: () => true,
    describe: (input) => `Change the answer rules of ${input.slug}: ${asked(changeOf(input))}.`,
    async preview(ctx, input) {
      const result = await ctx.services.previewAnswerRules(ctx.home, { slug: input.slug, change: changeOf(input) });
      if (!result.ok) throw new OperationError(result.reason);
      return result.widens.length === 0
        ? 'Callers hear nothing new from this.'
        : `Callers can hear more from this:\n${result.widens.map((line) => `- ${line}`).join('\n')}`;
    },
    // --yes may confirm a change that only narrows; the settings service refuses it for one that widens.
    scriptable: true,
  },
  async handler(ctx, input) {
    const result = await ctx.services.setAnswerRules(
      ctx.home,
      { slug: input.slug, change: changeOf(input) },
      changedBy(ctx),
    );
    if (!result.ok) throw new OperationError(result.reason);
    const { receptionist, setting, changed, revision } = result;
    return { receptionist, setting, changed, revision, next: `cardea settings rules show ${receptionist}` };
  },
};

export const RULES_OPERATIONS = [settingsRulesShowOperation, settingsRulesSetOperation] as const;
