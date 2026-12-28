// The quarantine operations (PANT-2942, S13.7, G28, D27, D41): list and show what triage quarantined
// for scam signals, and release one. Sender, subject and excerpt came from outside: the output marks
// them untrusted, so the API and MCP return them in the `untrusted` envelope. Releasing lets the thread
// be triaged without the quarantine again, so only a person at the terminal approves it. Adding one by
// hand (PANT-2943, the Inbox page) only narrows what Cardea does, so it needs a confirmation, not an
// approval.
import { z } from 'zod';
import type { HomePath } from '../../home/resolve.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import type { Slug } from '../../store/slug.js';
import type { Store } from '../../store/sqlite.js';
import { quarantineThread } from '../../triage/inbound.js';
import { getQuarantined, listQuarantine, type QuarantineEntry, releaseQuarantined } from '../../triage/quarantine.js';
import { TRIAGE_SIGNALS } from '../../triage/types.js';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';
import { byName } from './plain-words.js';
import { callerText, limitField, recordIdField } from './records.js';
import { connectionField, threadField } from './threads.js';

const entryOutput = () =>
  z.strictObject({
    id: z.string(),
    state: z.enum(['quarantined', 'released']),
    channel: z.string(),
    thread: z.string(),
    message_id: z.string().nullable(),
    quarantined_at: z.string(),
    released_at: z.string().nullable(),
    known_contact: z.boolean(),
    signals: z.array(
      z.strictObject({ signal: z.enum(TRIAGE_SIGNALS), by: z.enum(['rules', 'classifier']), note: z.string() }),
    ),
    notes: z.array(z.string()),
    sender: callerText(),
    sender_name: callerText(),
    subject: callerText(),
  });

const showOutput = z.strictObject({ entry: entryOutput().extend({ excerpt: callerText() }) });

function present(e: QuarantineEntry): z.infer<ReturnType<typeof entryOutput>> {
  return {
    id: e.id,
    state: e.state,
    channel: e.channelId,
    thread: e.threadId,
    message_id: e.messageId,
    quarantined_at: e.quarantinedAt,
    released_at: e.releasedAt,
    known_contact: e.knownContact,
    signals: e.signals.map(({ signal, by, note }) => ({ signal, by, note })),
    notes: e.notes,
    sender: e.senderAddress,
    sender_name: e.senderName,
    subject: e.subject,
  };
}

async function withStore<T>(home: HomePath, slug: Slug, fn: (store: Store) => Promise<T>): Promise<T> {
  const file = await openReceptionistFile(home, slug);
  try {
    return await fn(file.store);
  } finally {
    await file.close();
  }
}

const notFound = (slug: string) =>
  new OperationError(
    `There is no such quarantined message for receptionist ${slug}; run cardea quarantine list ${slug}.`,
  );

const listInput = z.strictObject({
  slug: slugField,
  state: z.enum(['quarantined', 'released']).optional(),
  limit: limitField,
});
const listOutput = z.strictObject({ entries: z.array(entryOutput()) });

export const quarantineListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'quarantine.list',
  description: 'List the messages triage quarantined for scam signals, newest first.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, state, limit }) {
    const entries = await withStore(ctx.home, slug, (store) => listQuarantine(store, { state, limit }));
    return { entries: entries.map(present) };
  },
};

const idInput = z.strictObject({ slug: slugField, id: recordIdField });

export const quarantineShowOperation: Operation<typeof idInput, typeof showOutput> = {
  name: 'quarantine.show',
  description: 'Show one quarantined message with its signals and an excerpt.',
  input: idInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, id }) {
    const entry = await withStore(ctx.home, slug, (store) => getQuarantined(store, id));
    if (!entry) throw notFound(slug);
    return { entry: { ...present(entry), excerpt: entry.excerpt } };
  },
};

const releaseOutput = z.strictObject({ id: z.string(), state: z.literal('released') });

const releaseText = ({ slug, id }: z.infer<typeof idInput>): string =>
  `Let a message through that was held back from ${slug} as suspicious (${id}). Its conversation is sorted again; a sender who is not verified still cannot reach you directly or book.`;

export const quarantineReleaseOperation: Operation<typeof idInput, typeof releaseOutput> = {
  name: 'quarantine.release',
  description: 'Release a quarantined message after terminal approval; its thread is triaged again without quarantine.',
  input: idInput,
  output: releaseOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  class: 'approval_required',
  approvalSummary: byName(releaseText),
  confirm: {
    required: () => true,
    scriptable: false,
    describe: releaseText,
  },
  async handler(ctx, { slug, id }) {
    const result = await withStore(ctx.home, slug, (store) => releaseQuarantined(store, id, ctx.actor));
    if (!result.ok) {
      if (result.reason === 'not_found') throw notFound(slug);
      throw new OperationError(`Quarantined message ${id} is already released.`);
    }
    return { id, state: 'released' };
  },
};

const addInput = z.strictObject({ slug: slugField, thread: threadField, connection: connectionField.optional() });
const addOutput = z.strictObject({ id: z.string(), state: z.literal('quarantined'), created: z.boolean() });

export const quarantineAddOperation: Operation<typeof addInput, typeof addOutput> = {
  name: 'quarantine.add',
  description:
    'Quarantine an inbound thread by hand (the connection defaults to channel.gmail): nothing more is drafted, sent or booked for it and its waiting draft is dropped. Only cardea quarantine release, approved at a terminal, lets it out.',
  input: addInput,
  output: addOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    scriptable: true,
    describe: ({ slug, connection = 'channel.gmail', thread }) =>
      `Quarantine thread ${thread} on ${connection} of ${slug}. Nothing more is drafted, sent or booked for it, and its waiting draft is dropped; only an approval at a terminal releases it.`,
  },
  async handler(ctx, { slug, connection = 'channel.gmail', thread }) {
    const result = await withStore(ctx.home, slug, (store) => quarantineThread(store, connection, thread));
    if (!result.ok)
      throw new OperationError(
        `Receptionist ${slug} has not triaged thread ${thread} on ${connection}; run cardea inbound list ${slug}.`,
      );
    return { id: result.id, state: 'quarantined', created: result.created };
  },
};

export const QUARANTINE_OPERATIONS = [
  quarantineAddOperation,
  quarantineListOperation,
  quarantineShowOperation,
  quarantineReleaseOperation,
] as const;
