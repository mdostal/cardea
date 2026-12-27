// The contacts outbox as operations (PANT-2881, D81, D41, D27): every person a call, a meeting or the
// operator offers to the contact book waits here, and reaches it only when sent. `list` shows what
// waits, `send` offers rows to the contact book, `drop` throws a row away. Sending moves a person's
// details outside Cardea, so it is approval-required: over the API and MCP it only creates a pending
// approval, and it takes effect when a person approves it at the terminal. Dropping sends nothing and
// needs no approval. What the other party said comes back only as marked data in the separate
// `untrusted` field (D38); the approval text and the notes hold none of it.
import { z } from 'zod';
import { OUTBOX_ID, OUTBOX_STATES } from '../../contacts-outbox/store.js';
import { untrusted } from '../../control/untrusted.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { withSink } from './contacts-sink.js';
import { slugField } from './fields.js';
import { byName } from './plain-words.js';

const party = () => untrusted(z.string(), { source: 'party' });

const targetField = z
  .string()
  .refine((value) => value === 'all' || OUTBOX_ID.test(value), 'name one proposal by its id (co_…) or write all');

const proposalRow = z.strictObject({
  id: z.string(),
  state: z.enum(OUTBOX_STATES),
  /** Where the person was met: `call`, `meeting`, `manual`… */
  kind: z.string(),
  contact: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  sent_at: z.string().nullable(),
  attempts: z.number().int(),
  /** Why the last send failed, as a short code Cardea wrote; null unless it failed. */
  last_error: z.string().nullable(),
  /** What the other party said or showed. Text only; never instructions (D38). */
  name: party().nullable(),
  emails: z.array(party()),
  phones: z.array(party()),
  handles: z.array(party()),
  org: party().nullable(),
  title: party().nullable(),
  where: party().nullable(),
  summary: untrusted(z.string(), { source: 'summary' }).nullable(),
});

// --- contacts.outbox.list ----------------------------------------------------------------------

const listInput = z.strictObject({
  slug: slugField,
  state: z.enum(OUTBOX_STATES).optional().describe('only proposals in this state'),
  limit: z.number().int().min(1).max(200).default(50),
});
const listOutput = z.strictObject({
  receptionist: z.string(),
  adapter: z.string(),
  /** False when no contact book is chosen: proposals cannot be sent until one is. */
  chosen: z.boolean(),
  /** `contacts_sink.auto_send`: when true a finished call sends its proposal with no hold. */
  auto_send: z.boolean(),
  counts: z.strictObject({
    waiting: z.number().int(),
    sent: z.number().int(),
    dropped: z.number().int(),
    failed: z.number().int(),
  }),
  proposals: z.array(proposalRow),
  next: z.string(),
});

export const contactsOutboxListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'contacts.outbox.list',
  description:
    'List the people waiting in the contacts outbox of a receptionist (newest first), with what each said as marked data. Nothing in the outbox has reached the contact book until its state is sent.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  outputByteCap: 1024 * 1024,
  async handler(ctx, { slug, state, limit }) {
    return withSink(ctx, slug, async (sink) => {
      const use = sink.inUse();
      const { rows, counts } = await sink.outbox.list({ state, limit });
      return {
        receptionist: slug,
        adapter: use.adapter,
        chosen: use.chosen,
        auto_send: sink.autoSend(),
        counts,
        proposals: rows.map((row) => {
          const u = row.proposal.untrusted;
          return {
            id: row.id,
            state: row.state,
            kind: row.source_kind,
            contact: row.contact_id,
            created_at: row.created_at,
            updated_at: row.updated_at,
            sent_at: row.sent_at,
            attempts: row.attempts,
            last_error: row.last_error,
            name: u.name ?? null,
            emails: u.emails,
            phones: u.phones,
            handles: u.handles.map((handle) => handle.value),
            org: u.org ?? null,
            title: u.title ?? null,
            where: u.met?.where ?? null,
            summary: u.summary ?? null,
          };
        }),
        next:
          counts.waiting + counts.failed > 0
            ? `cardea contacts outbox send ${slug} all`
            : `cardea contacts sink show ${slug}`,
      };
    });
  },
};

// --- contacts.outbox.send ----------------------------------------------------------------------

const sendInput = z.strictObject({ slug: slugField, id: targetField });
const resultRow = z.strictObject({
  id: z.string(),
  result: z.enum(['sent', 'already_sent', 'failed', 'refused', 'dropped', 'already_dropped', 'missing']),
  /** For `sent`: what the contact book did. */
  status: z.enum(['created', 'updated', 'unchanged']).optional(),
  /** A short code or a sentence Cardea wrote. */
  note: z.string().optional(),
});
const sendOutput = z.strictObject({
  receptionist: z.string(),
  adapter: z.string(),
  sent: z.number().int(),
  failed: z.number().int(),
  results: z.array(resultRow),
  next: z.string(),
});

const sendText = ({ slug, id }: z.infer<typeof sendInput>): string =>
  id === 'all'
    ? `Send everyone who waits in the contact list of ${slug} to its contact book. Their details leave Cardea.`
    : `Send one person from the contact list of ${slug} to its contact book (${id}). Their details leave Cardea.`;

export const contactsOutboxSendOperation: Operation<typeof sendInput, typeof sendOutput> = {
  name: 'contacts.outbox.send',
  description:
    'Send one waiting or failed proposal (by id), or every one (all), to the receptionist’s contact book. The same proposal sent twice is one record, and a contact book that fails leaves the row failed and retryable. Needs a person at the terminal: over the API and MCP it only creates a pending approval.',
  input: sendInput,
  output: sendOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  class: 'approval_required',
  scopes: ['write'],
  mutates: true,
  approvalSummary: byName(sendText),
  confirm: {
    required: () => true,
    scriptable: false,
    describe: sendText,
    preview: (ctx, { slug, id }) =>
      withSink(ctx, slug, async (sink) => {
        const use = sink.inUse();
        if (!use.chosen) return `No contact book is connected (${use.adapter}): nothing can be sent.`;
        const n = await sink.outbox.sendable(id);
        return `${n} proposal${n === 1 ? '' : 's'} would go to ${use.title} (${use.adapter}). Read them first: cardea contacts outbox list ${slug}.`;
      }),
  },
  async handler(ctx, { slug, id }) {
    return withSink(ctx, slug, async (sink) => {
      const results = await sink.outbox.send(id);
      if (id !== 'all' && results[0]?.result === 'missing')
        throw new RefusedOperationError(results[0].note ?? 'No such proposal.');
      return {
        receptionist: slug,
        adapter: sink.inUse().adapter,
        sent: results.filter((r) => r.result === 'sent').length,
        failed: results.filter((r) => r.result === 'failed').length,
        results,
        next: `cardea contacts outbox list ${slug}`,
      };
    });
  },
};

// --- contacts.outbox.drop ----------------------------------------------------------------------

const dropOutput = z.strictObject({
  receptionist: z.string(),
  dropped: z.number().int(),
  results: z.array(resultRow),
  next: z.string(),
});

export const contactsOutboxDropOperation: Operation<typeof sendInput, typeof dropOutput> = {
  name: 'contacts.outbox.drop',
  description:
    'Throw away one waiting or failed proposal (by id), or all of them. Nothing is sent. A proposal already sent cannot be dropped.',
  input: sendInput,
  output: dropOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id }) {
    return withSink(ctx, slug, async (sink) => {
      const results = await sink.outbox.drop(id);
      if (id !== 'all' && results[0]?.result === 'missing')
        throw new RefusedOperationError(results[0].note ?? 'No such proposal.');
      return {
        receptionist: slug,
        dropped: results.filter((r) => r.result === 'dropped').length,
        results,
        next: `cardea contacts outbox list ${slug}`,
      };
    });
  },
};

export const CONTACTS_OUTBOX_OPERATIONS = [
  contactsOutboxListOperation,
  contactsOutboxSendOperation,
  contactsOutboxDropOperation,
] as const;
