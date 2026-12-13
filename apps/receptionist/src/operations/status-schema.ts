import { z } from 'zod';
import { untrusted } from '../control/untrusted.js';
import { receptionistStateField } from './ops/fields.js';

export const statusEntry = z.strictObject({
  slug: z.string(),
  brand: untrusted(z.string(), { source: 'operator' }),
  state: receptionistStateField,
  reason: z.string().optional(),
});
