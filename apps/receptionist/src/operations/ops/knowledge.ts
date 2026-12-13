// The knowledge operations. `knowledge.public` shows the operator exactly what a caller could
// hear: it reads through the same door as a conversation, so nothing can be sayable and not listed.
// The text is the operator's own (only operator-written entries are public), so the fields are plain.
import { z } from 'zod';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';

const publicInput = z.strictObject({ slug: slugField });
const publicOutput = z.strictObject({
  entries: z.array(
    z.strictObject({
      id: z.string(),
      kind: z.enum(['faq', 'offer', 'info']),
      title: z.string(),
      body: z.string(),
      updated_at: z.string(),
    }),
  ),
});

/** Lists everything a receptionist knows that a caller can hear. */
export const knowledgePublicOperation: Operation<typeof publicInput, typeof publicOutput> = {
  name: 'knowledge.public',
  description: 'List exactly what a caller could hear from a receptionist: its public FAQs, offers and information.',
  input: publicInput,
  output: publicOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug }) {
    if (ctx.services.publicKnowledge === undefined) {
      throw new OperationError('This process cannot read knowledge; run cardea knowledge public at a terminal.');
    }
    const reader = await ctx.services.publicKnowledge(ctx.home, slug);
    return { entries: (await reader.list()).map((entry) => ({ ...entry })) };
  },
};
