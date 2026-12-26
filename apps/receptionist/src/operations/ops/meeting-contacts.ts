import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { fields } from '../../meetings/contact-extraction.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { withKnowledge } from './knowledge-access.js';
import { changedBy } from './meetings-chat.js';
import { recordIdField } from './records.js';

function service(ctx: OperationContext) {
  if (!ctx.services.meetingContacts) throw new RefusedOperationError('Meeting contacts are unavailable.');
  return ctx.services.meetingContacts;
}
const shared = { surfaces: { cli: true, api: true, mcp: true }, slugArg: 'slug' } as const;
const write = { ...shared, mutates: true, scopes: ['write'] } as const;
const meeting = z.strictObject({ slug: slugField, id: recordIdField });
const row = meeting.extend({ contact: recordIdField });
const edit = row.extend({ field: z.enum(fields), value: z.string().trim().min(1).max(500) });
const page = meeting.extend({ offset: z.number().int().nonnegative().default(0) });
const state = z.enum(['draft', 'approved', 'rejected']);
const changed = z.strictObject({ id: z.string(), state });
const extracted = z.strictObject({ added: z.number().int(), incomplete: z.boolean() });
const listed = z.strictObject({
  next: z.number().int().nullable(),
  contacts: z.array(
    z.strictObject({
      id: z.string(),
      state,
      update: z.boolean(),
      matches: z.array(untrusted(z.string(), { source: 'operator' })),
      fields: z.array(
        z.strictObject({
          field: z.enum(fields),
          value: untrusted(z.string(), { source: 'party' }),
          source: z.enum(['chat', 'transcript', 'operator']),
          message: z.string(),
        }),
      ),
    }),
  ),
});

export const extract: Operation<typeof meeting, typeof extracted> = {
  ...write,
  name: 'meetings.contacts.extract',
  description:
    'Extract held contact drafts from chat and labelled transcript turns using the configured model. Incomplete means model enrichment was unavailable or partial.',
  input: meeting,
  output: extracted,
  confirm: {
    required: () => true,
    scriptable: true,
    describe: ({ slug, id }) => `Extract contacts with the configured model for ${slug}, meeting ${id}.`,
  },
  handler: (ctx, { slug, id }) => service(ctx).extract(ctx.home, slug, id, changedBy(ctx)),
};
export const list: Operation<typeof page, typeof listed> = {
  ...shared,
  name: 'meetings.contacts.list',
  description:
    'Review up to 50 meeting contacts, source references and possible existing contacts. All values are untrusted claims.',
  input: page,
  output: listed,
  scopes: ['read_sensitive'],
  mutates: false,
  outputByteCap: 1024 * 1024,
  async handler(ctx, { slug, id, offset }) {
    const rows = await service(ctx).list(ctx.home, slug, id, offset);
    return withKnowledge(ctx, slug, async (knowledge) => {
      const contacts = [];
      for (const item of rows.slice(0, 50)) {
        const get = (key: string) => item.fields.find((v) => v.field === key)?.value;
        const email = get('email'),
          phone = get('phone'),
          name = get('name');
        const found = await knowledge.findContacts(email || phone ? { email, phone } : { name });
        const matches = found
          .filter((c) => c.kind === 'person' && (email || phone || c.name.toLowerCase() === name?.toLowerCase()))
          .map((c) => c.name);
        contacts.push({ ...item, matches, update: matches.length > 0 });
      }
      return { contacts, next: rows.length > 50 ? offset + 50 : null };
    });
  },
};
function decision(action: 'approve' | 'reject'): Omit<Operation<typeof row, typeof changed>, 'description'> {
  return {
    ...write,
    name: `meetings.contacts.${action}`,
    input: row,
    output: changed,
    confirm: {
      required: () => true,
      scriptable: true,
      describe: ({ slug, id, contact }) => `Record ${action} for ${slug}, meeting ${id}, contact ${contact}.`,
    },
    handler: (ctx, { slug, id, contact }) =>
      service(ctx).decide(ctx.home, slug, id, contact, { action }, changedBy(ctx)),
  };
}
export const approve = {
  ...decision('approve'),
  description: 'Approve a meeting contact without changing the address book or sending anything.',
};
export const reject = {
  ...decision('reject'),
  description: 'Reject a meeting contact without changing the address book or sending anything.',
};
export const editContact: Operation<typeof edit, typeof changed> = {
  ...write,
  name: 'meetings.contacts.edit',
  description: 'Correct one field and return the contact to draft with a new id.',
  input: edit,
  output: changed,
  confirm: {
    required: () => true,
    scriptable: true,
    describe: ({ slug, id, contact, field }) =>
      `Edit ${field} for ${slug}, meeting ${id}, contact ${contact} and hold again.`,
  },
  handler: (ctx, { slug, id, contact, field, value }) =>
    service(ctx).decide(ctx.home, slug, id, contact, { action: 'edit', field, value }, changedBy(ctx)),
};
const built = z.strictObject({ people: z.number().int(), fits: z.number().int(), incomplete: z.boolean() });
const quote = z
  .strictObject({
    text: untrusted(z.string(), { source: 'party' }),
    source: z.enum(['chat', 'transcript']),
    message: z.string(),
  })
  .nullable();
const packet = z.strictObject({
  built_at: z.string().nullable(),
  people: z.array(
    z.strictObject({
      rank: z.number().int(),
      contact: z.string(),
      state,
      name: untrusted(z.string(), { source: 'party' }),
      fit: z.number().int(),
      segments: z.array(
        z.strictObject({ number: z.number().int(), text: untrusted(z.string(), { source: 'operator' }) }),
      ),
      offer: quote,
      need: quote,
      draft: untrusted(z.string(), { source: 'summary' }).nullable(),
    }),
  ),
});

export const followUpBuild: Operation<typeof meeting, typeof built> = {
  ...write,
  name: 'meetings.followup.build',
  description:
    'Build the follow-up packet of a meeting from its reviewed contacts with the configured model: offers and needs with their sources, a rank by fit to the operator segments, and one draft line each. Sends nothing; drafts are for the outreach product.',
  input: meeting,
  output: built,
  confirm: {
    required: () => true,
    scriptable: true,
    describe: ({ slug, id }) => `Build the follow-up packet with the configured model for ${slug}, meeting ${id}.`,
  },
  handler: (ctx, { slug, id }) => service(ctx).followUp(ctx.home, slug, id, changedBy(ctx)),
};
export const followUpShow: Operation<typeof meeting, typeof packet> = {
  ...shared,
  name: 'meetings.followup.show',
  description:
    'Show the follow-up packet of a meeting, best fit first. Names, quotes and drafts are untrusted; drafts are suggestions that Cardea never sends.',
  input: meeting,
  output: packet,
  scopes: ['read_sensitive'],
  mutates: false,
  outputByteCap: 1024 * 1024,
  handler: (ctx, { slug, id }) => service(ctx).packet(ctx.home, slug, id),
};
export const MEETING_CONTACT_OPERATIONS = [
  extract,
  list,
  approve,
  reject,
  editContact,
  followUpBuild,
  followUpShow,
] as const;
