// `token.rotate` (f3-token-cmds, R0.3): replaces the operator token. The caller types a sentence that
// names the change; the output carries the new token's id and never the token. `token show` is not
// an operation: it prints the token, so it is never exposed over a control surface.
import { z } from 'zod';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';

/** The sentence the `confirm` field must hold, word for word. */
export const ROTATE_SENTENCE = 'rotate the operator token';

const rotateInput = z.strictObject({ confirm: z.string() });
const rotateOutput = z.strictObject({ rotated: z.literal(true), tokenId: z.string() });

/** Rotates the operator token; audited as `token_rotated`. A running service refuses the old token on its next request. */
export const tokenRotateOperation: Operation<typeof rotateInput, typeof rotateOutput> = {
  name: 'token.rotate',
  description: 'Replace the operator token; the old one stops working on the next request, without a restart.',
  input: rotateInput,
  output: rotateOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  async handler(ctx, { confirm }) {
    if (confirm.trim() !== ROTATE_SENTENCE) {
      throw new OperationError(`To rotate, confirm with the sentence "${ROTATE_SENTENCE}"; nothing changed.`);
    }
    const { tokenId } = await ctx.services.rotateOperatorToken(ctx.home);
    return { rotated: true, tokenId };
  },
};
