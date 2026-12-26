// The "Your rules" operations (PANT-3530). `rules.try` plays one kind of caller (a pushy seller, a real client, an
// urgent client, a recruiter, a wrong number) to a receptionist under its stored rules and returns what it said and
// how the call ended. It is a try-it conversation (try.ts): no memory is read or written and nothing is stored. The
// caller's lines are fixed text in code; the replies are model text, returned only as marked untrusted data (D41).
//
// `rules.learn` reads what the operator brings (a file or pasted notes) and, when asked, the Circleback notes and the
// operator's own lines of recent calls, on this install, for sentences that state a rule (rules-learn/suggest.ts).
// It returns suggestions, each with the sentence it came from; it changes nothing. Saying yes to one is
// `settings.set` or `settings.rules.set`, with their own confirmation and approval.
import { z } from 'zod';
import type { Comparison } from '../../contracts/notes-source.js';
import { untrusted } from '../../control/untrusted.js';
import { type LearnSource, learnRules } from '../../rules-learn/suggest.js';
import { RULE_SCENARIO_LINES, RULE_SCENARIO_WORDS, RULE_SCENARIOS } from '../../tryit/scenarios.js';
import { OperationError } from '../registry.js';
import { type CallRecordsAccess, maySeeSensitive, type Operation } from '../types.js';
import { slugField } from './fields.js';
import { refusing, sessions } from './try.js';

const tryInput = z.strictObject({ slug: slugField, scenario: z.enum(RULE_SCENARIOS) });
const tryOutput = z.strictObject({
  scenario: z.enum(RULE_SCENARIOS),
  /** What the scenario shows, in plain words. */
  words: z.string(),
  /** The receptionist's greeting; model or operator text. */
  opening_line: untrusted(z.string(), { source: 'assistant' }).nullable(),
  /** Each caller line (fixed text) and what the receptionist said back (model text). */
  turns: z.array(
    z.strictObject({ caller: z.string(), replies: untrusted(z.array(z.string()), { source: 'assistant' }) }),
  ),
  /** How the call ended: `forwarded`, `message_taken` or `ended`; null when it was still going after the last line. */
  outcome: z.enum(['forwarded', 'message_taken', 'ended']).nullable(),
});

export const rulesTryOperation: Operation<typeof tryInput, typeof tryOutput> = {
  name: 'rules.try',
  description:
    'Try your rules on the spot: play a pushy seller, a real client, an urgent client, a recruiter or a wrong number to a receptionist and read what it does. No memory is read or written and nothing is stored.',
  input: tryInput,
  output: tryOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, scenario }) {
    const tried = sessions(ctx);
    const started = await refusing(() => tried.start(ctx.home, { slug }));
    const turns: { caller: string; replies: string[] }[] = [];
    let outcome: 'forwarded' | 'message_taken' | 'ended' | null = null;
    try {
      for (const caller of RULE_SCENARIO_LINES[scenario]) {
        const turn = await refusing(() => tried.say(ctx.home, { sessionId: started.sessionId, text: caller }));
        turns.push({ caller, replies: turn.kind === 'replies' ? turn.replies : [] });
        if (turn.kind === 'replies' && turn.ended !== undefined) {
          outcome = turn.ended.kind;
          break;
        }
      }
    } finally {
      await tried.end(ctx.home, { sessionId: started.sessionId }).catch(() => undefined);
    }
    return {
      scenario,
      words: RULE_SCENARIO_WORDS[scenario],
      opening_line: started.openingLine ?? null,
      turns,
      outcome,
    };
  },
};

/** The most text read from a file in one call. */
export const LEARN_TEXT_MAX = 200_000;
/** The most recent calls read in one call. */
export const LEARN_CALLS_MAX = 50;

const learnInput = z
  .strictObject({
    slug: slugField,
    /** A file or pasted notes, as text. */
    text: z.string().max(LEARN_TEXT_MAX).optional(),
    /** How many recent calls to read: their Circleback notes and the operator's own lines. */
    calls: z.number().int().min(0).max(LEARN_CALLS_MAX).default(0),
  })
  .refine((input) => (input.text ?? '').trim() !== '' || input.calls > 0, {
    message: 'Give a file (text) or a number of recent calls to read.',
  });
const learnOutput = z.strictObject({
  suggestions: z.array(
    z.strictObject({
      /** The setting it would change; `answers.never_say` is the never-say list. */
      key: z.string(),
      /** How to say yes to it: `settings.set` with key and value, or `settings.rules.set` with `never_say_add`. */
      via: z.enum(['settings.set', 'settings.rules.set']),
      /** The value it would set or add, taken from the sentence. */
      value: untrusted(z.string(), { source: 'operator' }),
      /** The sentence it came from, exactly as it stands in the source. */
      sentence: untrusted(z.string(), { source: 'operator' }),
      /** Where the sentence is: `file`, `circleback <call id>` or `call <call id>`. */
      source: z.string(),
    }),
  ),
  /** How many calls were read. */
  calls_read: z.number().int(),
});

/**
 * What the operator has of recent calls: the Circleback notes, actions and transcript of a compared meeting, and the
 * operator's own lines of a call. Cardea's record of what a caller said is not read. A Circleback transcript has
 * everyone's words, so its source is named on each suggestion, and nothing applies without the operator's yes.
 */
async function callSources(
  records: CallRecordsAccess,
  limit: number,
): Promise<{ sources: LearnSource[]; read: number }> {
  const sources: LearnSource[] = [];
  const calls = limit === 0 ? [] : await records.listCalls({ limit });
  for (const call of calls) {
    const compared = await records.comparison?.(call.id);
    if (compared?.result) {
      const theirs = (JSON.parse(compared.result) as Comparison).circleback;
      sources.push({
        source: `circleback ${call.id}`,
        text: [theirs.notes, ...theirs.actions, theirs.transcript].join('\n'),
      });
    }
    const own = (await records.getCall(call.id))?.turns.filter((turn) => turn.role === 'operator') ?? [];
    if (own.length > 0) sources.push({ source: `call ${call.id}`, text: own.map((turn) => turn.text).join('\n') });
  }
  return { sources, read: calls.length };
}

export const rulesLearnOperation: Operation<typeof learnInput, typeof learnOutput> = {
  name: 'rules.learn',
  description:
    'Learn from my calls: read a file or notes you bring, and the Circleback notes and your own lines of recent calls, on this install, and suggest rules, each with the sentence it came from. Nothing applies until you say yes to it with settings.set or settings.rules.set. Requires read_sensitive.',
  input: learnInput,
  output: learnOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, text, calls }) {
    if (!maySeeSensitive(ctx)) throw new OperationError('rules.learn needs the read_sensitive scope.');
    const sources: LearnSource[] = text === undefined || text.trim() === '' ? [] : [{ source: 'file', text }];
    const fromCalls =
      calls === 0 ? { sources: [], read: 0 } : await callSources(await ctx.services.callRecords(ctx.home, slug), calls);
    return { suggestions: learnRules([...sources, ...fromCalls.sources]), calls_read: fromCalls.read };
  },
};

/** The scripted callers `rules.try` plays, for the CLI's help text. */
export { RULE_SCENARIOS };

export const YOUR_RULES_OPERATIONS = [rulesTryOperation, rulesLearnOperation] as const;
