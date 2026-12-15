import { z } from 'zod';
import { normaliseProfile } from '../../adapters/channel/linkedin-paste.js';
import { INBOUND_TEXT_CAP } from '../../channels/text/limits.js';
import { untrusted } from '../../control/untrusted.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { recordIdField } from './records.js';
import { oneOutput, toRow } from './replies.js';

function service(ctx: OperationContext) {
  if (!ctx.services.linkedin) throw new RefusedOperationError('LinkedIn paste is unavailable.');
  return ctx.services.linkedin;
}

const paste = z.strictObject({
  slug: slugField,
  profile: z
    .string()
    .trim()
    .max(2048)
    .refine((value) => !!normaliseProfile(value), 'Use a linkedin.com/in/ profile address.'),
  name: z.string().trim().min(1).max(128),
  text: z.string().trim().min(1).max(INBOUND_TEXT_CAP),
});
const result = oneOutput.extend({ name: untrusted(z.string(), { source: 'party' }) });
const mark = z.strictObject({ slug: slugField, id: recordIdField });
const write = {
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
} as const;

export const linkedinPasteOperation: Operation<typeof paste, typeof result> = {
  ...write,
  name: 'linkedin.paste',
  description: 'Draft a held reply to a pasted LinkedIn message. Send manually.',
  input: paste,
  output: result,
  async handler(ctx, { slug, ...message }) {
    return { name: message.name, reply: toRow(await service(ctx).paste(ctx.home, slug, message)) };
  },
};

export const linkedinMarkSentOperation: Operation<typeof mark, typeof oneOutput> = {
  ...write,
  name: 'linkedin.mark_sent',
  description: 'Record that the operator sent a held LinkedIn reply by hand.',
  input: mark,
  output: oneOutput,
  async handler(ctx, { slug, id }) {
    return { reply: toRow(await service(ctx).markSent(ctx.home, slug, id)) };
  },
};
