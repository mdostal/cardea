import { z } from 'zod';
import type { Operation } from '../types.js';
import { receptionistStateField } from './fields.js';

const statusInput = z.strictObject({});

const statusOutput = z.strictObject({
  receptionists: z.array(
    z.strictObject({
      slug: z.string(),
      brand: z.string(),
      state: receptionistStateField,
      reason: z.string().optional(),
    }),
  ),
});

/** The same answer as `GET /api/v1/status`: every receptionist, ready or blocked with the reason. */
export const statusGetOperation: Operation<typeof statusInput, typeof statusOutput> = {
  name: 'status.get',
  description: 'Show every receptionist of the instance as ready, or blocked with the reason.',
  input: statusInput,
  output: statusOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  async handler(ctx) {
    const rows = await ctx.services.receptionistStatus(ctx.home);
    return {
      receptionists: rows.map(({ slug, brand, state, reason }) =>
        reason === undefined ? { slug, brand, state } : { slug, brand, state, reason },
      ),
    };
  },
};
