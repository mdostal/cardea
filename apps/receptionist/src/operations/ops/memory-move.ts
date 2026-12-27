// `memory.move` (M6-08): copies caller cards and conversations to another memory adapter
// (such as `memory.mnemosyne`), checks the counts, and leaves the old ones until erased.
import { z } from 'zod';
import { type MemoryMoveAccess, MemoryMoveError } from '../../core/memory-move.js';
import type { Slug } from '../../store/slug.js';
import { OperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { adapterName, byName } from './plain-words.js';

async function withMove<T>(
  ctx: OperationContext,
  slug: Slug,
  fn: (access: MemoryMoveAccess) => Promise<T>,
): Promise<T> {
  if (ctx.services.memoryMove === undefined) {
    throw new OperationError('memory move is not available in this process.');
  }
  try {
    const access = await ctx.services.memoryMove(ctx.home, slug);
    try {
      return await fn(access);
    } finally {
      await access.close();
    }
  } catch (error) {
    if (error instanceof MemoryMoveError) throw new OperationError(error.message);
    throw error;
  }
}

const moveInput = z.strictObject({
  slug: slugField,
  to: z.string().min(1).max(128),
});

const count = z.number().int().nonnegative();

const moveOutput = z.strictObject({
  receptionist: z.string(),
  to: z.string(),
  cards_found: count,
  cards_copied: count,
  conversations_found: count,
  conversations_copied: count,
  counts_match: z.boolean(),
});

const moveText = (input: z.infer<typeof moveInput>): string =>
  `Copy what ${input.slug} remembers about callers, and its conversations, to another memory: ${adapterName(input.to)}. The old records stay as they are.`;

export const memoryMoveOperation: Operation<typeof moveInput, typeof moveOutput> = {
  name: 'memory.move',
  description:
    'Copy caller cards and conversations to another memory adapter (for example memory.mnemosyne), check the counts, and leave the old records in place until erased.',
  input: moveInput,
  output: moveOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  approvalRequiredWhen: () => true,
  approvalRequiredWhenLabel: 'copies caller cards and conversations to another memory adapter',
  approvalSummary: byName(moveText),
  confirm: {
    required: () => true,
    describe: moveText,
    scriptable: false,
  },
  handler: (ctx, input) =>
    withMove(ctx, input.slug, async (access) => {
      const result = await access.move(input.to);
      return {
        receptionist: input.slug,
        to: input.to,
        cards_found: result.cardsFound,
        cards_copied: result.cardsCopied,
        conversations_found: result.conversationsFound,
        conversations_copied: result.conversationsCopied,
        counts_match: result.countsMatch,
      };
    }),
};

export const MEMORY_MOVE_OPERATIONS = [memoryMoveOperation] as const;
