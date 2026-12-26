// `approvals.list` (D41): what waits for a person at the terminal. It only reads. Approving is
// `cardea approve <id>` at a terminal and has no API or MCP form (operations/exclusions.ts).
import { z } from 'zod';
import { withApprovalsStore } from '../../control/approvals/store.js';
import { mayReach, type Operation } from '../types.js';

const listInput = z.strictObject({});
const listOutput = z.strictObject({
  approvals: z.array(
    z.strictObject({
      id: z.string(),
      operation: z.string(),
      /** The described change: fixed wording plus validated input, never a protected value. */
      summary: z.string(),
      /** The surface that asked. */
      surface: z.enum(['cli', 'api', 'mcp']),
      expires_at: z.string(),
      /** Why it can never apply any more, in fixed words; null while it can be approved (PANT-3520). */
      outdated: z.string().nullable(),
    }),
  ),
});

export const approvalsListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'approvals.list',
  description: 'List pending approvals with their full described change, expiry and requesting surface.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const pending = await withApprovalsStore(ctx.home, (store) => store.listPending());
    // A caller limited to some receptionists sees theirs and the changes to the install itself.
    const seen = pending.filter((p) => p.receptionistSlug === null || mayReach(ctx, p.receptionistSlug));
    return {
      approvals: await Promise.all(
        seen.map(async (p) => ({
          id: p.id,
          operation: p.operation,
          summary: p.summary,
          surface: p.surface,
          expires_at: new Date(p.expiresAt).toISOString(),
          outdated: (await ctx.outdated?.(p.operation, JSON.parse(p.inputJson))) ?? null,
        })),
      ),
    };
  },
};
