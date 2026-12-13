import { z } from 'zod';
import { receptionistStateField } from './ops/fields.js';

export const statusEntry = z.strictObject({
  slug: z.string(),
  brand: z.string(),
  state: receptionistStateField,
  reason: z.string().optional(),
});
