// The contact book as operations (`contacts_sink`, D81): which sink a receptionist offers the people it
// meets to, and offering one person by hand. An offer goes into the contacts outbox (PANT-2881) and
// waits there: nothing reaches the contact book until it is sent (`contacts.outbox.send`, which is the
// approval-required step). Adding to the outbox keeps its own approval, so an API or MCP client can only
// ask: the details a person typed are often pasted from a mail or a call, and a client must not fill the
// operator's outbox unasked. The text of the contact comes back as marked data in the separate
// `untrusted` field (D38) and the approval text never holds it.
import { z } from 'zod';
import {
  networkingFromOnePager,
  type OnePagerNetworking,
  onePagerSummary,
  onePagerSummaryLines,
} from '../../contacts-outbox/one-pager.js';
import { OUTBOX_OPEN_LIMIT } from '../../contacts-outbox/store.js';
import { untrusted } from '../../control/untrusted.js';
import { type ContactsSinkAccess, ContactsSinkError } from '../../core/contacts-sink.js';
import { fetchPage, type PageFormat } from '../../knowledge/page.js';
import { PAGE_MAX_CHARS } from '../../knowledge/page-lines.js';
import type { Slug } from '../../store/slug.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { emailField, phoneField } from './contacts.js';
import { slugField } from './fields.js';
import { byName } from './plain-words.js';

export async function withSink<T>(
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
  /** `contacts_sink.auto_send`: true when a finished call or meeting sends its contact with no hold. */
  auto_send: z.boolean(),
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
          ? 'People wait in the contacts outbox and are offered to this contact book only after you send them.'
          : 'No contact book is connected: nothing about a person leaves Cardea. Cardea keeps each contact’s level, the basic lists and handovers.',
        auto_send: sink.autoSend(),
        next: use.chosen ? `cardea contacts outbox list ${slug}` : `cardea settings wizard ${slug} contacts_sink`,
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
    /** Their one-pager (PANT-3325): a public https address, or a file as its name and its text. */
    one_pager: z
      .union(
        [
          z.string().min(1).max(2000),
          z.strictObject({
            name: z
              .string()
              .min(1)
              .max(200)
              .regex(/^[^/\\\0]+$/, 'must be a file name, not a path'),
            text: z.string().max(PAGE_MAX_CHARS, `the file is larger than ${PAGE_MAX_CHARS} characters`),
          }),
        ],
        { error: () => 'pass the https address of the one-pager, or a file as its name and its text' },
      )
      .optional(),
  })
  .refine((input) => input.email !== undefined || input.phone !== undefined, {
    message: 'name the person by --email or --phone, so the same person is one record',
    path: ['email'],
  });

const party = () => untrusted(z.string(), { source: 'operator' });
const oneSheet = () => untrusted(z.string(), { source: 'party' });

const formatOf = (name: string, text: string): PageFormat =>
  /\.x?html?$/i.test(name) || /^\s*<(!doctype html|html)\b/i.test(text.slice(0, 500)) ? 'html' : 'text';

/**
 * Reads a one-pager into its author's networking fields and its three summary lines (PANT-3540); a page that
 * says none of what they do, who they serve, their referrals or what it costs is refused.
 */
async function readOnePager(
  ctx: OperationContext,
  from: string | { name: string; text: string },
): Promise<{ networking: OnePagerNetworking; leftOut: number; lines: string }> {
  let read: { text: string; format: PageFormat };
  if (typeof from === 'string') {
    const page = await (ctx.services.fetchPage ?? fetchPage)(from);
    if (!page.ok) throw new RefusedOperationError(`${page.reason} Nothing was held.`);
    read = page;
  } else read = { text: from.text, format: formatOf(from.name, from.text) };
  const found = networkingFromOnePager(read.text, read.format);
  const summary = onePagerSummary(read.text, read.format);
  if (Object.keys(found.networking).length === 0 && summary.cost === undefined) {
    throw new RefusedOperationError(
      'Nothing in the one-pager says what they do, who they serve, which referrals they give or want, or what it costs. A page that builds itself in the browser has no text to read: pass a file with the text instead. Nothing was held.',
    );
  }
  return { ...found, lines: onePagerSummaryLines(summary) };
}
const proposeOutput = z.strictObject({
  receptionist: z.string(),
  adapter: z.string(),
  /**
   * `queued`: waiting in the outbox. `updated`: the same person was held or sent before and now waits with
   * the new details. `unchanged`: nothing differed. `not_kept`: no contact book is chosen, so nothing is held.
   */
  status: z.enum(['queued', 'updated', 'unchanged', 'not_kept']),
  /** The outbox row, `co_…`; no text from the contact. Null when nothing is held. */
  outbox_id: z.string().nullable(),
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
    /** Read from the one-pager: their words, never Cardea's judgement of the fit. */
    what_they_do: oneSheet().optional(),
    who_they_serve: oneSheet().optional(),
    referral_fit: oneSheet().optional(),
  }),
  /** Lines of the one-pager left out because they talk to an assistant; null without a one-pager. */
  one_pager_left_out: z.number().nullable(),
  /**
   * The page was filed onto the record of a seller or would-be partner heard out earlier (PANT-3540), with its
   * three summary lines (what, cost, red flags) in `sent.summary`; null otherwise.
   */
  filed_with: z.enum(['seller', 'partner']).nullable(),
});

/** The outbox is full: the operator is asked to send or drop before adding more. */
function refuseFull(slug: string): never {
  throw new RefusedOperationError(
    `The contacts outbox of ${slug} holds ${OUTBOX_OPEN_LIMIT} proposals that wait or failed. Send or drop some (cardea contacts outbox list ${slug}) before adding more.`,
  );
}

const proposeText = ({ slug, email, phone, one_pager }: z.infer<typeof proposeInput>): string =>
  `Put ${email ?? phone} on the contact list of ${slug}${one_pager === undefined ? '' : ', with what their one-pager says they do, who they serve and which referrals they want'}. Nothing leaves Cardea until you send it.`;

export const contactsSinkProposeOperation: Operation<typeof proposeInput, typeof proposeOutput> = {
  name: 'contacts.sink.propose',
  description:
    'Add one person you name to the receptionist’s contacts outbox, where it waits for you to send it to the contact book. With their one-pager (https or file), what it says they do, who they serve and which referrals they give or want is held with them, in its own words. The same person added again is the same row. A one-pager from a seller or would-be partner heard out earlier is filed onto their record with three lines: what they offer, what it costs and any red flags. Nothing is sent, and with no contact book chosen nothing else is held or read. A person approves it at the terminal.',
  input: proposeInput,
  output: proposeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  class: 'approval_required',
  scopes: ['write'],
  mutates: true,
  approvalSummary: byName(proposeText),
  confirm: {
    required: () => true,
    scriptable: false,
    describe: proposeText,
    preview: (ctx, { slug }) =>
      withSink(ctx, slug, async (sink) => {
        const use = sink.inUse();
        return use.chosen
          ? `It waits in the outbox for ${use.title} (${use.adapter}); you send it from there.`
          : `No contact book is connected (${use.adapter}): nothing will be held or sent.`;
      }),
  },
  async handler(ctx, input) {
    return withSink(ctx, input.slug, async (sink) => {
      const use = sink.inUse();
      // With no contact book chosen nothing is held, so the one-pager is not read either; a page from a seller or
      // would-be partner on file is the exception: it is filed onto their record, which is held regardless.
      const heard = input.email === undefined ? undefined : await sink.heardOut(input.email);
      const read =
        input.one_pager === undefined || (!use.chosen && heard === undefined)
          ? undefined
          : await readOnePager(ctx, input.one_pager);
      const { proposal, key, result, filedWith } = await sink.propose({
        name: input.name,
        email: input.email,
        phone: input.phone,
        linkedin: input.linkedin,
        org: input.org,
        title: input.title,
        where: input.where,
        summary: input.summary,
        networking: read?.networking,
        onePagerLines: read?.lines,
      });
      const u = proposal.untrusted;
      return {
        receptionist: input.slug,
        adapter: use.adapter,
        status: result.status === 'full' ? refuseFull(input.slug) : result.status,
        outbox_id:
          result.status === 'queued' || result.status === 'updated' || result.status === 'unchanged' ? result.id : null,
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
          ...(u.networking?.whatTheyDo === undefined ? {} : { what_they_do: u.networking.whatTheyDo }),
          ...(u.networking?.whoTheyServe === undefined ? {} : { who_they_serve: u.networking.whoTheyServe }),
          ...(u.networking?.referralFit === undefined ? {} : { referral_fit: u.networking.referralFit }),
        },
        one_pager_left_out: read?.leftOut ?? null,
        filed_with: filedWith ?? null,
      };
    });
  },
};

export const CONTACTS_SINK_OPERATIONS = [contactsSinkShowOperation, contactsSinkProposeOperation] as const;
