import { createHash } from 'node:crypto';
import { z } from 'zod';
import { normaliseProfile } from '../../adapters/channel/linkedin-paste.js';
import { markOutreach } from '../../replies/outreach.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';

const input = z.strictObject({
  slug: slugField,
  person: z
    .string()
    .trim()
    .max(2048)
    .refine(
      (value) => !!normaliseProfile(value) || z.email().safeParse(value).success,
      'Expected an email or LinkedIn profile.',
    ),
});
const output = z.strictObject({ marked: z.boolean() });
function operation(marked: boolean): Operation<typeof input, typeof output> {
  return {
    name: marked ? 'outreach.mark' : 'outreach.unmark',
    description: marked
      ? 'Leave a person to another outreach tool.'
      : 'Remove a local outreach mark after terminal approval. Provider checks still apply.',
    input,
    output,
    surfaces: { cli: true, api: true, mcp: true },
    slugArg: 'slug',
    mutates: true,
    scopes: marked ? ['write'] : ['admin'],
    ...(!marked
      ? {
          class: 'approval_required' as const,
          confirm: {
            required: () => true,
            scriptable: false,
            describe: ({ slug, person }: z.infer<typeof input>) =>
              `Remove the outreach mark for ${slug} (address SHA-256 ${createHash('sha256').update(person).digest('hex')}) and allow replies if other checks pass.`,
          },
        }
      : {}),
    async handler(ctx, { slug, person }) {
      const file = await openReceptionistFile(ctx.home, slug);
      try {
        await markOutreach(file.store, normaliseProfile(person) ?? person.toLowerCase(), marked);
        return { marked };
      } finally {
        await file.close();
      }
    },
  };
}
export const outreachMark = operation(true);
export const outreachUnmark = operation(false);
