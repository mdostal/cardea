// The "Your rules" operations (PANT-3530). `rules.try` plays one kind of caller (a pushy seller, a real client, an
// urgent client, a recruiter, a wrong number) to a receptionist under its stored rules and returns what it said and
// how the call ended. It is a try-it conversation (try.ts): no memory is read or written and nothing is stored. The
// caller's lines are fixed text in code; the replies are model text, returned only as marked untrusted data (D41).
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { RULE_SCENARIO_LINES, RULE_SCENARIO_WORDS, RULE_SCENARIOS } from '../../tryit/scenarios.js';
import type { Operation } from '../types.js';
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

export const YOUR_RULES_OPERATIONS = [rulesTryOperation] as const;
