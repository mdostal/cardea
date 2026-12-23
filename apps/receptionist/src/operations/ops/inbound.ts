// The Inbox operation (PANT-2943, S13.12, D27): one row per inbound thread a receptionist triaged, with
// the connection and account, who answers it, its route and signals, its newest draft and whether
// Cardea can send it, its quarantine, and the lane the Inbox page shows it in. Sender, subject, preview,
// thread id and the draft came from outside or from the model: the output marks them untrusted, so the
// API and MCP return them in the `untrusted` envelope. Reading it changes nothing.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { replySentFrom } from '../../replies/service.js';
import { storedMailConnections } from '../../settings/service.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import { THREAD_OWNER_SOURCES, THREAD_OWNERS } from '../../threads/owners.js';
import { INBOX_LANES, type InboxThread, listInbox } from '../../triage/inbound.js';
import { TRIAGE_ROUTES, TRIAGE_SIGNALS } from '../../triage/types.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';
import { callerText, limitField } from './records.js';

const threadRow = z.strictObject({
  connection: z.string(),
  /** The account label after `channel.gmail:`; null for a connection's first account. */
  account: z.string().nullable(),
  thread: untrusted(z.string(), { source: 'party' }),
  session_id: z.string().nullable(),
  lane: z.enum(INBOX_LANES),
  route: z.enum(TRIAGE_ROUTES),
  held: z.boolean(),
  verified: z.boolean(),
  seller: z.boolean(),
  known_contact: z.boolean(),
  signals: z.array(
    z.strictObject({ signal: z.enum(TRIAGE_SIGNALS), by: z.enum(['rules', 'classifier']), note: z.string() }),
  ),
  notes: z.array(z.string()),
  received_at: z.string(),
  triaged_at: z.string(),
  messages: z.number().int().nonnegative(),
  owner: z.enum(THREAD_OWNERS),
  owner_set_by: z.enum(THREAD_OWNER_SOURCES).nullable(),
  quarantine: z.strictObject({ id: z.string(), state: z.enum(['quarantined', 'released']) }).nullable(),
  reply: z
    .strictObject({
      id: z.string(),
      state: z.enum(['held', 'sent', 'dropped']),
      /** `cardea`: `replies.approve` sends it. `in_gmail`: the operator sends the draft from Gmail. */
      sent_from: z.enum(['cardea', 'in_gmail', 'in_imap', 'manual']),
      draft_text: untrusted(z.string(), { source: 'assistant' }),
      edited_text: untrusted(z.string(), { source: 'operator' }).nullable(),
      created_at: z.string(),
      sent_at: z.string().nullable(),
    })
    .nullable(),
  sender: callerText(),
  sender_name: callerText(),
  subject: callerText(),
  preview: callerText(),
});

const listInput = z.strictObject({
  slug: slugField,
  lane: z.enum(INBOX_LANES).optional().describe('only threads in this lane: open, waiting, sent or quarantined'),
  limit: limitField,
});
const listOutput = z.strictObject({ threads: z.array(threadRow) });

function accountOf(connection: string): string | null {
  const at = connection.indexOf(':');
  return at === -1 ? null : connection.slice(at + 1);
}

function present(t: InboxThread, sentFrom: 'cardea' | 'in_gmail' | 'in_imap' | 'manual'): z.infer<typeof threadRow> {
  return {
    connection: t.channelId,
    account: accountOf(t.channelId),
    thread: t.threadId,
    session_id: t.sessionId,
    lane: t.lane,
    route: t.route,
    held: t.held,
    verified: t.verified,
    seller: t.seller,
    known_contact: t.knownContact,
    signals: t.signals.map(({ signal, by, note }) => ({ signal, by, note })),
    notes: t.notes,
    received_at: t.receivedAt,
    triaged_at: t.triagedAt,
    messages: t.messages,
    owner: t.owner,
    owner_set_by: t.ownerSetBy,
    quarantine: t.quarantine,
    reply:
      t.reply === null
        ? null
        : {
            id: t.reply.id,
            state: t.reply.state,
            sent_from: sentFrom,
            draft_text: t.reply.draftText,
            edited_text: t.reply.editedText,
            created_at: t.reply.createdAt,
            sent_at: t.reply.sentAt,
          },
    sender: t.senderAddress,
    sender_name: t.senderName,
    subject: t.subject,
    preview: t.preview,
  };
}

export const inboundListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'inbound.list',
  description:
    'List the inbound threads a receptionist triaged, newest first: connection, owner, route, signals, the newest draft, quarantine and lane (open, waiting, sent, quarantined).',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, lane, limit }) {
    const file = await openReceptionistFile(ctx.home, slug);
    try {
      const threads = await listInbox(file.store, { ...(lane === undefined ? {} : { lane }), limit });
      // Approve is offered exactly where `replies.approve` would send: for Gmail, by the connection's
      // autonomy mode (PANT-2940).
      const rows = [];
      for (const t of threads) {
        const from =
          t.reply === null ? 'cardea' : await replySentFrom(file.store, slug, t.reply.id, storedMailConnections);
        rows.push(present(t, from));
      }
      return { threads: rows };
    } finally {
      await file.close();
    }
  },
};

export const INBOUND_OPERATIONS = [inboundListOperation] as const;
