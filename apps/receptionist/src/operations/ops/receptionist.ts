import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { blurbField, brandField, receptionistStateField, slugField } from './fields.js';
import { answerValue, notesOf, plainSetup, setupNotes, setupRequest } from './setup.js';

// The setup answers document: the identity answers and every other answer of the wizard's plan.
const addInput = z.object({ slug: slugField, brand: brandField, blurb: blurbField }).catchall(answerValue);

const addOutput = z.strictObject({ slug: z.string(), recovered: z.boolean(), ...setupNotes, next: z.string() });

/** Adds a receptionist with its own SQLite file to an initialised home, from the setup answers. */
export const receptionistAddOperation: Operation<typeof addInput, typeof addOutput> = {
  name: 'receptionist.add',
  description: 'Add a receptionist with its own database to the instance from the setup answers.',
  input: addInput,
  output: addOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  setup: plainSetup,
  async handler(ctx, answers) {
    const result = await ctx.services.createReceptionist(ctx.home, setupRequest(ctx, plainSetup.answers(answers)));
    if (!result.ok) throw new OperationError(result.reason);
    return {
      slug: result.slug,
      recovered: result.recovered,
      ...notesOf(result),
      next: 'cardea receptionist list',
    };
  },
};

const listInput = z.strictObject({});

const listOutput = z.strictObject({
  receptionists: z.array(
    z.strictObject({
      slug: z.string(),
      brand: untrusted(z.string(), { source: 'operator' }),
      state: receptionistStateField,
    }),
  ),
});

/** Lists the receptionists in the registry. */
export const receptionistListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'receptionist.list',
  description: 'List the receptionists of the instance with their slug, brand and state.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const rows = await ctx.services.listReceptionists(ctx.home);
    return { receptionists: rows.map(({ slug, brand, state }) => ({ slug, brand, state })) };
  },
};
