// The messages a receptionist took (s1-call-records-ops). Caller fields are untrusted data: the
// output schema marks them, so the API and MCP return them in the `untrusted` envelope and the CLI
// prints them under "Quoted caller text:". Reading them needs `read_sensitive`.
import { z } from 'zod';
import { OperationError } from '../registry.js';
import type { Operation, StoredMessage } from '../types.js';
import { slugField } from './fields.js';
import { callerText, limitField, recordIdField, summaryText } from './records.js';

const messageOutput = () =>
  z.strictObject({
    id: z.string(),
    call_id: z.string().nullable(),
    created_at: z.string(),
    read: z.boolean(),
    read_at: z.string().nullable(),
    caller_name: callerText(),
    callback_number: callerText(),
    reason: callerText(),
    note: callerText(),
    summary: summaryText(),
  });

function present(m: StoredMessage): z.infer<ReturnType<typeof messageOutput>> {
  return {
    id: m.id,
    call_id: m.callId,
    created_at: m.createdAt,
    read: m.readAt !== null,
    read_at: m.readAt,
    caller_name: m.callerName,
    callback_number: m.callbackNumber,
    reason: m.reason,
    note: m.note,
    summary: m.summary,
  };
}

const notFound = (slug: string) =>
  new OperationError(`There is no such message for receptionist ${slug}; run cardea messages list ${slug}.`);

const listInput = z.strictObject({
  slug: slugField,
  unread: z.boolean().default(false),
  limit: limitField,
});
const listOutput = z.strictObject({ messages: z.array(messageOutput()) });

/** Lists one receptionist's messages, newest first. */
export const messagesListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'messages.list',
  description: "List a receptionist's messages, newest first; --unread shows only unread ones.",
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, unread, limit }) {
    const records = await ctx.services.callRecords(ctx.home, slug);
    const rows = await records.listMessages({ unreadOnly: unread, limit });
    return { messages: rows.map(present) };
  },
};

const showInput = z.strictObject({ slug: slugField, id: recordIdField });
const showOutput = z.strictObject({ message: messageOutput() });

/** Shows one message. */
export const messagesShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'messages.show',
  description: 'Show one message a receptionist took.',
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, id }) {
    const records = await ctx.services.callRecords(ctx.home, slug);
    const message = await records.getMessage(id);
    if (message === undefined) throw notFound(slug);
    return { message: present(message) };
  },
};

const readInput = z.strictObject({ slug: slugField, id: recordIdField });
const readOutput = z.strictObject({ id: z.string(), read_at: z.string(), changed: z.boolean() });

/** Marks a message read; audited as `message_read`. Marking it again changes nothing. */
export const messagesMarkReadOperation: Operation<typeof readInput, typeof readOutput> = {
  name: 'messages.mark_read',
  description: 'Mark a message read so it leaves the unread list.',
  input: readInput,
  output: readOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id }) {
    const records = await ctx.services.callRecords(ctx.home, slug);
    const result = await records.markMessageRead(id, new Date().toISOString(), { actor: ctx.actor });
    if (result === undefined) throw notFound(slug);
    return { id, read_at: result.readAt, changed: result.changed };
  },
};
