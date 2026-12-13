import { z } from 'zod';
import { untrusted } from '../control/untrusted.js';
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
        state: z.enum(['running', 'failed', 'not_started']),
        reason: z.string().optional(),
      }),
    )
    .optional(),
});
