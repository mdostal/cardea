// The answer rules as operations (memory and rules plan 4.6, 4.12): what a receptionist may answer
// callers from, how much at once, and what it must never say. A change that lets a caller hear more
// (creating the block, another kind of entry, more entries, dropping a never-say phrase) is
// approval-required (D41); any other change is confirmed. Which one a change is depends on what is
// stored, so the settings service decides it: here for the approval, and again as it writes.
import { z } from 'zod';
import {
  ACCOUNT_ASSURANCES,
  ACCOUNTS_BLOCK,
  type AccountRulesChange,
  accountKeySchema,
  accountKeysSchema,
} from '../../answers/account-rules.js';
import {
  ANSWER_SOURCES,
  ANSWERS_BLOCK,
  type AnswerRulesChange,
  answerSources,
  EMPTY_LIST,
  entriesPerTurn,
  listFrom,
  neverSayList,
  neverSayPhrase,
  WHEN_UNKNOWN,
} from '../../answers/rules.js';
import { untrusted } from '../../control/untrusted.js';
import { OperationError } from '../registry.js';
import type { ChangeBy, Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { byName, settingWords } from './plain-words.js';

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
  accounts: z
    .strictObject({
      version: z.number(),
      min_assurance: z.string(),
      keys: z.array(z.string()),
    })
    .nullable(),
  accounts_note: z.string().nullable(),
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
    'Show the answer rules of a receptionist: from which public knowledge it may answer callers, how many entries at once, what it does when it does not know, what it must never say, account rules (for internal-call-centre), and whether answering is on.',
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug }) {
    const result = await ctx.services.showAnswerRules(ctx.home, slug);
    if (!result.ok) throw new OperationError(result.reason);
    const { receptionist, revision, level, may_respond, answering, answers, accounts, accounts_note } = result;
    return {
      receptionist,
      revision,
      level,
      may_respond,
      answering,
      answers:
        answers === null ? null : { ...answers, sources: [...answers.sources], never_say: [...answers.never_say] },
      accounts: accounts === null ? null : { ...accounts, keys: [...accounts.keys] },
      accounts_note,
      next: nextStep(receptionist, result),
    };
  },
};

const RULE_BLOCKS = [ANSWERS_BLOCK, ACCOUNTS_BLOCK] as const;

const setInput = z.strictObject({
  slug: slugField,
  block: z.enum(RULE_BLOCKS, { error: () => `the rule block to set is ${RULE_BLOCKS.join(' or ')}` }),
  sources: z.preprocess(listFrom(','), answerSources.optional()),
  max_entries_per_turn: z.preprocess(numberFrom, entriesPerTurn.optional()),
  when_unknown: z.enum(WHEN_UNKNOWN, { error: () => `when_unknown is ${WHEN_UNKNOWN.join(' or ')}` }).optional(),
  never_say: z.preprocess(listFrom(';'), neverSayList.optional()),
  never_say_add: neverSayPhrase.optional(),
  never_say_remove: neverSayPhrase.optional(),
  min_assurance: z
    .enum(ACCOUNT_ASSURANCES, { error: () => `min_assurance is ${ACCOUNT_ASSURANCES.join(' or ')}` })
    .optional(),
  keys: z.preprocess(listFrom(','), accountKeysSchema.optional()),
  key_add: accountKeySchema.optional(),
  key_remove: accountKeySchema.optional(),
});
type SetInput = z.infer<typeof setInput>;

const setOutput = z.strictObject({
  receptionist: z.string(),
  setting: z.string(),
  changed: z.boolean(),
  revision: z.number(),
  next: z.string(),
});

const answerChangeOf = (input: SetInput): AnswerRulesChange => ({
  sources: input.sources,
  max_entries_per_turn: input.max_entries_per_turn,
  when_unknown: input.when_unknown,
  never_say: input.never_say,
  never_say_add: input.never_say_add,
  never_say_remove: input.never_say_remove,
});

const accountChangeOf = (input: SetInput): AccountRulesChange => ({
  min_assurance: input.min_assurance,
  keys: input.keys,
  key_add: input.key_add,
  key_remove: input.key_remove,
});

const listed = (items: readonly string[]): string => (items.length === 0 ? EMPTY_LIST : items.join(', '));

const SOURCE_WORDS: Readonly<Record<(typeof ANSWER_SOURCES)[number], string>> = {
  faq: 'questions and answers',
  offer: 'what you offer',
  info: 'general information',
};
const ASSURANCE_WORDS: Readonly<Record<(typeof ACCOUNT_ASSURANCES)[number], string>> = {
  carrier_attested: 'the phone company vouches for the number',
  verified: 'the caller is verified',
};

/** What the call asks for, from its input alone: the approval and the confirmation show it. */
function asked(input: SetInput): string {
  if (input.block === ACCOUNTS_BLOCK) {
    const change = accountChangeOf(input);
    const parts: string[] = [];
    if (change.min_assurance !== undefined) parts.push(`only when ${ASSURANCE_WORDS[change.min_assurance]}`);
    if (change.keys !== undefined) parts.push(`it may tell ${listed(change.keys)}`);
    if (change.key_add !== undefined) parts.push(`it may also tell ${change.key_add}`);
    if (change.key_remove !== undefined) parts.push(`it no longer tells ${change.key_remove}`);
    return parts.length === 0 ? 'the usual rules' : parts.join('; ');
  }
  const change = answerChangeOf(input);
  const parts: string[] = [];
  const quoted = (phrase: string) => JSON.stringify(phrase);
  if (change.sources !== undefined)
    parts.push(`it answers from ${listed(change.sources.map((one) => SOURCE_WORDS[one]))}`);
  if (change.max_entries_per_turn !== undefined) parts.push(`at most ${change.max_entries_per_turn} facts at once`);
  if (change.when_unknown !== undefined) parts.push(`when it does not know: ${settingWords(change.when_unknown)}`);
  if (change.never_say !== undefined) parts.push(`the never-say list becomes ${listed(change.never_say.map(quoted))}`);
  if (change.never_say_add !== undefined) parts.push(`never say ${quoted(change.never_say_add)}`);
  if (change.never_say_remove !== undefined) parts.push(`may say ${quoted(change.never_say_remove)} again`);
  return parts.length === 0
    ? `it answers from ${listed(ANSWER_SOURCES.map((one) => SOURCE_WORDS[one]))}, unless you chose already`
    : parts.join('; ');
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

const rulesText = (input: SetInput): string =>
  input.block === ACCOUNTS_BLOCK
    ? `Change what ${input.slug} tells callers about their own account: ${asked(input)}.`
    : `Change what ${input.slug} answers callers: ${asked(input)}.`;

/** Sets the answer or account rules of one receptionist. */
export const settingsRulesSetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: 'settings.rules.set',
  description:
    'Set the answer rules (block: answers) or account rules (block: accounts, for internal-call-centre) of a receptionist. What is left out keeps its value. A change that lets callers hear more needs a person to approve it at the terminal: over the API and MCP it creates a pending approval. Any other change needs a confirmation.',
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async approvalRequiredWhen(input, check) {
    const result =
      input.block === ACCOUNTS_BLOCK
        ? await check?.services.previewAccountRules(check.home, { slug: input.slug, change: accountChangeOf(input) })
        : await check?.services.previewAnswerRules(check.home, { slug: input.slug, change: answerChangeOf(input) });
    return result?.ok !== true || result.widens.length > 0;
  },
  approvalRequiredWhenLabel:
    'it lets callers hear more: the first answer/account rules, another source/key, more entries, lower assurance floor, or a never-say phrase removed',
  approvalSummary: byName(rulesText),
  confirm: {
    required: () => true,
    describe: rulesText,
    async preview(ctx, input) {
      const result =
        input.block === ACCOUNTS_BLOCK
          ? await ctx.services.previewAccountRules(ctx.home, { slug: input.slug, change: accountChangeOf(input) })
          : await ctx.services.previewAnswerRules(ctx.home, { slug: input.slug, change: answerChangeOf(input) });
      if (!result.ok) throw new OperationError(result.reason);
      return result.widens.length === 0
        ? 'Callers hear nothing new from this.'
        : `Callers can hear more from this:\n${result.widens.map((line) => `- ${line}`).join('\n')}`;
    },
    // --yes may confirm a change that only narrows; the settings service refuses it for one that widens.
    scriptable: true,
  },
  async handler(ctx, input) {
    const result =
      input.block === ACCOUNTS_BLOCK
        ? await ctx.services.setAccountRules(
            ctx.home,
            { slug: input.slug, change: accountChangeOf(input) },
            changedBy(ctx),
          )
        : await ctx.services.setAnswerRules(
            ctx.home,
            { slug: input.slug, change: answerChangeOf(input) },
            changedBy(ctx),
          );
    if (!result.ok) throw new OperationError(result.reason);
    const { receptionist, setting, changed, revision } = result;
    return { receptionist, setting, changed, revision, next: `cardea settings rules show ${receptionist}` };
  },
};

export const RULES_OPERATIONS = [settingsRulesShowOperation, settingsRulesSetOperation] as const;
