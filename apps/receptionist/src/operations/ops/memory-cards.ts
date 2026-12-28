// `memory.cards.build` (M6-02): puts the calls already stored on the cards of their callers. Each call
// is one model call, so the number is said before anything runs. No output holds text from a card.
import { z } from 'zod';
import { type CallerCardsAccess, CallerCardsError } from '../../core/caller-cards.js';
import type { Slug } from '../../store/slug.js';
import { OperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { byName } from './plain-words.js';

async function withCards<T>(
  ctx: OperationContext,
  slug: Slug,
  fn: (cards: CallerCardsAccess) => Promise<T>,
): Promise<T> {
  if (ctx.services.callerCards === undefined) {
    throw new OperationError('the cards of callers are not available in this process.');
  }
  try {
    const cards = await ctx.services.callerCards(ctx.home, slug);
    try {
      return await fn(cards);
    } finally {
      await cards.close();
    }
  } catch (error) {
    if (error instanceof CallerCardsError) throw new OperationError(error.message);
    throw error;
  }
}

const buildInput = z.strictObject({ slug: slugField, dry_run: z.boolean().default(false) });

const count = z.number().int().nonnegative();

const buildOutput = z.strictObject({
  receptionist: z.string(),
  dry_run: z.boolean(),
  /** Stored calls that are on no card yet; each is one model call. */
  model_calls: count,
  updated: count,
  failed: count,
});

const buildText = (input: z.infer<typeof buildInput>): string =>
  `Have the AI model of ${input.slug} read its stored calls that are not summed up yet, and write what it remembers about each caller.`;

export const memoryCardsBuildOperation: Operation<typeof buildInput, typeof buildOutput> = {
  name: 'memory.cards.build',
  description:
    'Put the stored calls of vouched-for callers that are on no card yet on the cards of their callers, oldest first, with one model call each; with dry_run, only say how many. Approval-required over the API and MCP.',
  input: buildInput,
  output: buildOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  approvalRequiredWhen: (input) => !input.dry_run,
  approvalRequiredWhenLabel: 'dry_run is false (sends stored calls to the model)',
  approvalSummary: byName(buildText),
  confirm: {
    required: (input) => !input.dry_run,
    describe: buildText,
    preview: (ctx, input) =>
      withCards(ctx, input.slug, async (cards) => {
        const calls = (await cards.missing()).length;
        return `This takes ${calls} model call${calls === 1 ? '' : 's'}, one for each stored call that is on no card yet.`;
      }),
    scriptable: false,
  },
  handler: (ctx, input) =>
    withCards(ctx, input.slug, async (cards) => {
      const result = { receptionist: input.slug, dry_run: input.dry_run, model_calls: (await cards.missing()).length };
      if (input.dry_run) return { ...result, updated: 0, failed: 0 };
      const { done, failed } = await cards.build();
      return { ...result, updated: done, failed };
    }),
};

export const MEMORY_CARDS_OPERATIONS = [memoryCardsBuildOperation] as const;
