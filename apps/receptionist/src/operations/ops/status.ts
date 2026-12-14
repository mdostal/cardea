import { z } from 'zod';
import { statusEntry } from '../status-schema.js';
import { mayReach, type Operation } from '../types.js';

const statusInput = z.strictObject({});

const statusOutput = z.strictObject({ receptionists: z.array(statusEntry) });

/**
 * The same answer as `GET /api/v1/status`: every receptionist the caller may reach, ready or blocked
 * with the reason.
 */
export const statusGetOperation: Operation<typeof statusInput, typeof statusOutput> = {
  name: 'status.get',
  description: 'Show every receptionist of the instance as ready, or blocked with the reason.',
  input: statusInput,
  output: statusOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const rows = (await ctx.services.receptionistStatus(ctx.home)).filter((row) => mayReach(ctx, row.slug));
    return {
      receptionists: rows.map(({ slug, brand, state, reason, channels, calendar }) => ({
        slug,
        brand,
        state,
        ...(reason === undefined ? {} : { reason }),
        ...(channels === undefined ? {} : { channels }),
        ...(calendar === undefined ? {} : { calendar }),
      })),
    };
  },
};
