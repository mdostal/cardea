import { createHash } from 'node:crypto';
import { z } from 'zod';
import { normaliseProfile } from '../../adapters/channel/linkedin-paste.js';
import { markOutreach } from '../../replies/outreach.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';
import { byName } from './plain-words.js';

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

const change = {
  input,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  mutates: true,
} as const;
function update(marked: boolean): Operation<typeof input, typeof output>['handler'] {
  return async (ctx, { slug, person }) => {
    const file = await openReceptionistFile(ctx.home, slug);
    try {
      await markOutreach(file.store, normaliseProfile(person) ?? person.toLowerCase(), marked);
      return { marked };
    } finally {
      await file.close();
    }
  };
}
export const outreachMark: Operation<typeof input, typeof output> = {
  ...change,
  name: 'outreach.mark',
  description: 'Leave a person to another outreach tool.',
  scopes: ['write'],
  handler: update(true),
};
/** The person as a hash: an API or MCP answer never repeats the address it was given. */
const personCode = (person: string): string => `Address SHA-256 ${createHash('sha256').update(person).digest('hex')}.`;

const unmarkText = ({ slug }: z.infer<typeof input>): string =>
  `Let ${slug} reply to this person again: they are no longer marked as somebody you are writing to elsewhere. The other checks still apply.`;

export const outreachUnmark: Operation<typeof input, typeof output> = {
  ...change,
  name: 'outreach.unmark',
  description: 'Remove a local outreach mark after terminal approval. Provider checks still apply.',
  scopes: ['admin'],
  class: 'approval_required',
  approvalSummary: byName(unmarkText),
  approvalDetails: ({ person }) => [personCode(person)],
  confirm: {
    required: () => true,
    scriptable: false,
    describe: (input) => `${unmarkText(input)} ${personCode(input.person)}`,
  },
  handler: update(false),
};
