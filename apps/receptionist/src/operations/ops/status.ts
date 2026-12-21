import { z } from 'zod';
import { statusEntry } from '../status-schema.js';
import { mayReach, type Operation } from '../types.js';
import { serviceView } from './where.js';

const statusInput = z.strictObject({});

const statusOutput = z.strictObject({
  receptionists: z.array(statusEntry),
  /** This machine's user service that starts Cardea at boot, when one is installed (s11-where-it-runs). */
  service: serviceView.optional(),
});

/**
 * The same answer as `GET /api/v1/status`: every receptionist the caller may reach, ready or blocked
 * with the reason; and the user service, when this machine has one.
 */
export const statusGetOperation: Operation<typeof statusInput, typeof statusOutput> = {
  name: 'status.get',
  description:
    "Show every receptionist of the instance as ready, or blocked with the reason, and this machine's Cardea user service when there is one.",
  input: statusInput,
  output: statusOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const rows = (await ctx.services.receptionistStatus(ctx.home)).filter((row) => mayReach(ctx, row.slug));
    // A service that cannot be read is left out: the receptionists' status is what this reports first.
    const service = await ctx.services.where?.serviceState(ctx.home).catch(() => null);
    return {
      receptionists: rows.map(({ slug, brand, state, reason, channels, calendar }) => ({
        slug,
        brand,
        state,
        ...(reason === undefined ? {} : { reason }),
        ...(channels === undefined ? {} : { channels }),
        ...(calendar === undefined ? {} : { calendar }),
      })),
      ...(service === undefined || service === null ? {} : { service }),
    };
  },
};
