// `approvals.list` (D41): what waits for a person at the terminal. It only reads. Approving is
// `cardea approve <id>` at a terminal and has no API or MCP form (operations/exclusions.ts).
// `approvals.ran_out` (PANT-3542): what expired in the last 30 days and nobody asked again. Asking again is
// `cardea ask-again <id>` or a signed-in browser, never the API or MCP (D41).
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
      /** Who asked (`token:<id>`, `ui`, `mcp:<token or client>`); requests from one may be approved together. */
      asked_by: z.string().nullable(),
      expires_at: z.string(),
      /** Why it can never apply any more, in fixed words; null while it can be approved (PANT-3520). */
      outdated: z.string().nullable(),
    }),
  ),
});

export const approvalsListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'approvals.list',
  description: 'List pending approvals with their full described change, expiry, requesting surface and who asked.',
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
          asked_by: p.requester ?? null,
          expires_at: new Date(p.expiresAt).toISOString(),
          outdated: (await ctx.outdated?.(p.operation, JSON.parse(p.inputJson))) ?? null,
        })),
      ),
    };
  },
};

const ranOutInput = z.strictObject({});
const ranOutOutput = z.strictObject({
  approvals: z.array(
    z.strictObject({
      id: z.string(),
      operation: z.string(),
      summary: z.string(),
      surface: z.enum(['cli', 'api', 'mcp']),
      asked_by: z.string().nullable(),
      /** When it stopped waiting. */
      ran_out_at: z.string(),
      /** Until when it is listed and can be asked again. */
      kept_until: z.string(),
    }),
  ),
});

export const approvalsRanOutOperation: Operation<typeof ranOutInput, typeof ranOutOutput> = {
  name: 'approvals.ran_out',
  description:
    'List approvals that ran out in the last 30 days and were not asked again, newest first. Only a person asks again, with cardea ask-again <id> or in a signed-in browser.',
  input: ranOutInput,
  output: ranOutOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const ranOut = await withApprovalsStore(ctx.home, (store) => store.listRanOut());
    return {
      approvals: ranOut
        .filter((p) => p.receptionistSlug === null || mayReach(ctx, p.receptionistSlug))
        .map((p) => ({
          id: p.id,
          operation: p.operation,
          summary: p.summary,
          surface: p.surface,
          asked_by: p.requester ?? null,
          ran_out_at: new Date(p.expiresAt).toISOString(),
          kept_until: new Date(p.ranOutUntil ?? p.expiresAt).toISOString(),
        })),
    };
  },
};
