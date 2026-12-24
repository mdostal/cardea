import { z } from 'zod';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { blurbField, brandField, slugField } from './fields.js';
import { answerValue, notesOf, renamedSetup, setupNotes, setupRequest } from './setup.js';

// The setup answers document, with the slug under the name `receptionist`.
const input = z
  .object({ receptionist: slugField, brand: brandField, blurb: blurbField.default('') })
  .catchall(answerValue);

const initItem = z.enum(['home', 'registry', 'operator token', 'receptionist']);

const output = z.strictObject({
  home: z.string(),
  receptionist: z.string(),
  created: z.array(initItem),
  existed: z.array(initItem),
  // Present only when a re-run adopted what a crashed run left behind.
  recovered: z.array(initItem).optional(),
  ...setupNotes,
  next: z.string(),
});

const setup = renamedSetup('receptionist', 'slug');

/** Creates the instance home, the registry, the first receptionist and the operator token; changes nothing that exists. */
export const initOperation: Operation<typeof input, typeof output> = {
  name: 'init',
  description:
    'Create the instance home, the registry, the first receptionist and the operator token from the setup answers. Anything that already exists is left unchanged.',
  input,
  output,
  surfaces: { cli: true, api: false, mcp: false },
  scopes: ['admin'],
  mutates: true,
  setup,
  async handler(ctx, answers) {
    const result = await ctx.services.initInstance(ctx.home, setupRequest(ctx, setup.answers(answers)));
    if (!result.ok) throw new OperationError(result.reason);
    return {
      home: result.home,
      receptionist: result.slug,
      created: [...result.created],
      existed: [...result.existed],
      ...(result.recovered === undefined ? {} : { recovered: [...result.recovered] }),
      ...notesOf(result),
      next: 'cardea receptionist list',
    };
  },
};
