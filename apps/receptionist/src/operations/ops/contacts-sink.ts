// The contact book as operations (`contacts_sink`, D81): which sink a receptionist offers the people it
// meets to, and offering one person by hand. Offering sends a person's details outside Cardea, so it
// needs a person at the terminal; over the API and MCP it only creates a pending approval (D41). The
// text of the contact is what a person typed, often pasted from a mail or a call, so it comes back as
// marked data in the separate `untrusted` field (D38) and the approval text never holds it.
// Holding every proposal for the operator's OK, and sending them in batches, is the contacts outbox.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { type ContactsSinkAccess, ContactsSinkError } from '../../core/contacts-sink.js';
import type { Slug } from '../../store/slug.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { emailField, phoneField } from './contacts.js';
import { slugField } from './fields.js';

async function withSink<T>(
  ctx: OperationContext,
  slug: Slug,
  run: (sink: ContactsSinkAccess) => Promise<T>,
): Promise<T> {
  const open = ctx.services.contactsSink;
  if (open === undefined)
    throw new RefusedOperationError('This process cannot reach the contact book of a receptionist.');
  let sink: ContactsSinkAccess;
  try {
    sink = await open(ctx.home, slug);
  } catch (error) {
    if (error instanceof ContactsSinkError) throw new RefusedOperationError(error.message);
    throw error;
  }
  try {
    return await run(sink);
  } catch (error) {
    if (error instanceof ContactsSinkError) throw new RefusedOperationError(error.message);
    throw error;
  } finally {
    await sink.close();
  }
}

// --- contacts.sink.show ------------------------------------------------------------------------

const showInput = z.strictObject({ slug: slugField });
const showOutput = z.strictObject({
  receptionist: z.string(),
  adapter: z.string(),
  title: z.string(),
  /** False when no contact book is chosen and the built-in one that keeps nothing stands in. */
  chosen: z.boolean(),
  /** What happens to a person this receptionist meets, in Cardea's own words. */
  keeps: z.string(),
  next: z.string(),
});

export const contactsSinkShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'contacts.sink.show',
  description:
    'Show where a receptionist offers the people it meets: the contact book it uses, or the built-in one that keeps nothing outside Cardea.',
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    return withSink(ctx, slug, async (sink) => {
      const use = sink.inUse();
      return {
        receptionist: slug,
        adapter: use.adapter,
        title: use.title,
        chosen: use.chosen,
        keeps: use.chosen
          ? 'People are offered to this contact book only after you approve them.'
          : 'No contact book is connected: nothing about a person leaves Cardea. Cardea keeps each contact’s level, the basic lists and handovers.',
        next: use.chosen
          ? `cardea adapters check ${slug} contacts_sink`
          : `cardea settings wizard ${slug} contacts_sink`,
      };
    });
  },
};

// --- contacts.sink.propose ---------------------------------------------------------------------

const text = (max: number) => z.string().trim().min(1).max(max);
const proposeInput = z
  .strictObject({
    slug: slugField,
    name: text(200),
    email: emailField.optional(),
    phone: phoneField.optional(),
    linkedin: z.url().max(2048).optional(),
    org: text(200).optional(),
    title: text(200).optional(),
    where: text(500).optional(),
    summary: text(2000).optional(),
  })
  .refine((input) => input.email !== undefined || input.phone !== undefined, {
    message: 'name the person by --email or --phone, so the same person is one record',
    path: ['email'],
  });

const party = () => untrusted(z.string(), { source: 'operator' });
const proposeOutput = z.strictObject({
  receptionist: z.string(),
  adapter: z.string(),
  /** `not_kept` when the receptionist uses the built-in sink that keeps nothing. */
  status: z.enum(['created', 'updated', 'unchanged', 'not_kept']),
  /** The sink's own id for the record; no text from the contact. */
  record: z.string().nullable(),
  contact: z.string(),
  dedupe_ref: z.string(),
  sent: z.strictObject({
    name: party(),
    emails: z.array(party()),
    phones: z.array(party()),
    linkedin: party().optional(),
    org: party().optional(),
    title: party().optional(),
    where: party().optional(),
    summary: party().optional(),
  }),
});

export const contactsSinkProposeOperation: Operation<typeof proposeInput, typeof proposeOutput> = {
  name: 'contacts.sink.propose',
  description:
    'Offer one person you name to the receptionist’s contact book now. The same person offered again is the same record. With no contact book chosen nothing is sent. A person approves it at the terminal.',
  input: proposeInput,
  output: proposeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  class: 'approval_required',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    scriptable: false,
    describe: ({ slug, email, phone }) =>
      `Offer the contact ${email ?? phone} to the contact book of ${slug}. Their details leave Cardea if a contact book is connected.`,
    preview: (ctx, { slug }) =>
      withSink(ctx, slug, async (sink) => {
        const use = sink.inUse();
        return use.chosen
          ? `The details go to ${use.title} (${use.adapter}).`
          : `No contact book is connected (${use.adapter}): nothing will be sent.`;
      }),
  },
  async handler(ctx, input) {
    return withSink(ctx, input.slug, async (sink) => {
      const use = sink.inUse();
      const { proposal, key, result } = await sink.propose({
        name: input.name,
        email: input.email,
        phone: input.phone,
        linkedin: input.linkedin,
        org: input.org,
        title: input.title,
        where: input.where,
        summary: input.summary,
      });
      const u = proposal.untrusted;
      return {
        receptionist: input.slug,
        adapter: use.adapter,
        status: result.status,
        record: result.id ?? null,
        contact: proposal.cardeaContactId,
        dedupe_ref: key,
        sent: {
          name: u.name ?? input.name,
          emails: u.emails,
          phones: u.phones,
          ...(u.handles[0] === undefined ? {} : { linkedin: u.handles[0].value }),
          ...(u.org === undefined ? {} : { org: u.org }),
          ...(u.title === undefined ? {} : { title: u.title }),
          ...(u.met?.where === undefined ? {} : { where: u.met.where }),
          ...(u.summary === undefined ? {} : { summary: u.summary }),
        },
      };
    });
  },
};

export const CONTACTS_SINK_OPERATIONS = [contactsSinkShowOperation, contactsSinkProposeOperation] as const;
