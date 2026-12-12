import { z } from 'zod';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { blurbField, brandField, receptionistStateField, slugField } from './fields.js';

const addInput = z.strictObject({ slug: slugField, brand: brandField, blurb: blurbField });

const addOutput = z.strictObject({ slug: z.string(), recovered: z.boolean(), next: z.string() });

/** Adds a receptionist with its own SQLite file to an initialised home. */
export const receptionistAddOperation: Operation<typeof addInput, typeof addOutput> = {
  name: 'receptionist.add',
  description: 'Add a receptionist with its own database to the instance.',
  input: addInput,
  output: addOutput,
  scopes: ['write'],
  async handler(ctx, { slug, brand, blurb }) {
    const result = await ctx.services.createReceptionist(ctx.home, { slug, brand, blurb });
    if (!result.ok) throw new OperationError(result.reason);
    return { slug: result.slug, recovered: result.recovered, next: 'cardea receptionist list' };
  },
};

const listInput = z.strictObject({});

const listOutput = z.strictObject({
  receptionists: z.array(z.strictObject({ slug: z.string(), brand: z.string(), state: receptionistStateField })),
});

/** Lists the receptionists in the registry. */
export const receptionistListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'receptionist.list',
  description: 'List the receptionists of the instance with their slug, brand and state.',
  input: listInput,
  output: listOutput,
  scopes: ['read'],
  async handler(ctx) {
    const rows = await ctx.services.listReceptionists(ctx.home);
    return { receptionists: rows.map(({ slug, brand, state }) => ({ slug, brand, state })) };
  },
};
