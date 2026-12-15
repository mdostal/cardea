import { z } from 'zod';
import { untrusted } from '../control/untrusted.js';
import { SyncFailureSchema } from '../meetings/sync-state.js';
import { receptionistStateField } from './ops/fields.js';

export const statusEntry = z.strictObject({
  slug: z.string(),
  brand: untrusted(z.string(), { source: 'operator' }),
  state: receptionistStateField,
  reason: z.string().optional(),
  /**
   * The connected text channels, from the running service only: each one's state, and why one did
   * not start (a fixed text or the adapter's own error message, never what a party wrote).
   */
  channels: z
    .array(
      z.strictObject({
        adapter: z.string(),
        notify: z.boolean().optional(),
        state: z.enum(['running', 'connecting', 'failed', 'not_started']),
        reason: z.string().optional(),
      }),
    )
    .optional(),
  /** Only while the receptionist's calendar cannot be read: since when, and a fixed reason. */
  calendar: z.strictObject({ state: z.literal('failing'), since: z.string(), reason: SyncFailureSchema }).optional(),
});
