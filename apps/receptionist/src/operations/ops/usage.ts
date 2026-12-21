// The usage facts of a receptionist's finished calls and meetings (PANT-2889, D8): minutes on the
// carrier, minutes STT listened, characters TTS spoke and the model's tokens in and out, each under the
// adapter that did the work. Facts only: Cardea has no prices and no plans, so nothing here is money;
// the operator or a wrapper product prices them. Ids and numbers only, so `read` is enough.
import { z } from 'zod';
import { USAGE_CAPABILITIES, USAGE_UNITS } from '../../events/types.js';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';
import { limitField } from './records.js';

const listInput = z.strictObject({ slug: slugField, limit: limitField });
const listOutput = z.strictObject({
  calls: z.array(
    z.strictObject({
      call_id: z.string(),
      started_at: z.string(),
      ended_at: z.string(),
      channel_id: z.string(),
      /** The meeting the conversation was held in; null for every other call. */
      meeting_id: z.string().nullable(),
      /** Empty for a call written before usage was kept. */
      items: z.array(
        z.strictObject({
          capability: z.enum(USAGE_CAPABILITIES),
          adapter_id: z.string(),
          unit: z.enum(USAGE_UNITS),
          amount: z.number().int().nonnegative(),
        }),
      ),
    }),
  ),
});

/** Lists the usage facts of one receptionist's finished calls and meetings, newest first. */
export const usageListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'usage.list',
  description:
    "List the usage of a receptionist's finished calls and meetings, newest first: carrier and STT time, TTS characters and model tokens per adapter. Facts only, no prices.",
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, limit }) {
    const records = await ctx.services.callRecords(ctx.home, slug);
    if (records.listUsage === undefined) throw new OperationError('Usage is not available in this process.');
    const calls = await records.listUsage({ limit });
    return {
      calls: calls.map((call) => ({
        call_id: call.callId,
        started_at: call.startedAt,
        ended_at: call.endedAt,
        channel_id: call.channelId,
        meeting_id: call.meetingId,
        items: call.items.map((item) => ({
          capability: item.capability,
          adapter_id: item.adapterId,
          unit: item.unit,
          amount: item.amount,
        })),
      })),
    };
  },
};
