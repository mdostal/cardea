// `token.rotate` (f3-token-cmds, R0.3; f6b-scopes-tokens, B6b.27): replaces the operator, read-only,
// or mcp token. The caller types a sentence that names the change; the output carries the new
// token's id and never the token. `token show` is not an operation: it prints the token, so it is
// never exposed over a control surface.
import { z } from 'zod';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';

/** The sentence the `confirm` field must hold, word for word, for the operator token. */
export const ROTATE_SENTENCE = 'rotate the operator token';

export function rotateSentenceFor(scope: 'operator' | 'read' | 'mcp' = 'operator'): string {
  if (scope === 'read') return 'rotate the read token';
  if (scope === 'mcp') return 'rotate the mcp token';
  return ROTATE_SENTENCE;
}

const rotateInput = z.strictObject({
  confirm: z.string(),
  scope: z.enum(['operator', 'read', 'mcp']).optional(),
});
const rotateOutput = z.strictObject({ rotated: z.literal(true), tokenId: z.string() });

/** Rotates the operator, read, or mcp token; audited as `token_rotated`. A running service refuses the old token on its next request. */
export const tokenRotateOperation: Operation<typeof rotateInput, typeof rotateOutput> = {
  name: 'token.rotate',
  description:
    'Replace the operator, read, or mcp token; the old one stops working on the next request, without a restart.',
  input: rotateInput,
  output: rotateOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: ({ scope }) =>
    `Replace the ${scope === 'read' ? 'read-only' : scope === 'mcp' ? 'AI client' : 'main'} access token of this install. The old one stops working at once.`,
  async handler(ctx, { confirm, scope }) {
    const target = scope ?? 'operator';
    const expected = rotateSentenceFor(target);
    const trimmed = confirm.trim();
    if (trimmed !== expected && !(target !== 'operator' && trimmed === ROTATE_SENTENCE)) {
      throw new OperationError(`To rotate, confirm with the sentence "${expected}"; nothing changed.`);
    }
    const { tokenId } = await ctx.services.rotateOperatorToken(ctx.home, target);
    return { rotated: true, tokenId };
  },
};
