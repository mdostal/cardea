import { z } from 'zod';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { blurbField, brandField, slugField } from './fields.js';

const input = z.strictObject({ receptionist: slugField, brand: brandField, blurb: blurbField });

const initItem = z.enum(['home', 'registry', 'operator token', 'receptionist']);

const output = z.strictObject({
  home: z.string(),
  receptionist: z.string(),
  created: z.array(initItem),
  existed: z.array(initItem),
  // Present only when a re-run adopted what a crashed run left behind.
  recovered: z.array(initItem).optional(),
  next: z.string(),
});

/** Creates the instance home, the registry, the first receptionist and the operator token; changes nothing that exists. */
export const initOperation: Operation<typeof input, typeof output> = {
  name: 'init',
  description:
    'Create the instance home, the registry, the first receptionist and the operator token. Anything that already exists is left unchanged.',
  input,
  output,
  scopes: ['admin'],
  async handler(ctx, { receptionist, brand, blurb }) {
    const result = await ctx.services.initInstance(ctx.home, { slug: receptionist, brand, blurb });
    if (!result.ok) throw new OperationError(result.reason);
    return {
      home: result.home,
      receptionist: result.slug,
      created: [...result.created],
      existed: [...result.existed],
      ...(result.recovered === undefined ? {} : { recovered: [...result.recovered] }),
      next: 'cardea receptionist list',
    };
  },
};
