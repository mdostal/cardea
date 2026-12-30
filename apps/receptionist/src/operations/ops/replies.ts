// Held replies operations (s6-replies-that-wait, D27, D61): list, show, approve, edit, and drop
// held replies waiting for the operator. Exposed on CLI, API, MCP, and operator UI.
// Conversation lines from outside parties come back only under `untrusted`.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { SEEN_MARK } from '../../outgoing/newer.js';
import { YES_DOES } from '../../replies/service.js';
import { HELD_REPLY_STATES, REVIEW_OUTCOMES, REVIEW_STATES, type StoredHeldReply } from '../../replies/store.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext, RepliesServices } from '../types.js';
import { maySeeSensitive } from '../types.js';
import { slugField } from './fields.js';
import { limitField, recordIdField } from './records.js';

const repliesServicesOf = (ctx: OperationContext): RepliesServices => {
  if (ctx.services.replies === undefined) {
    throw new RefusedOperationError('Held reply operations are not available in this build.');
  }
  return ctx.services.replies;
};

const replyFields = {
  id: z.string(),
  session_id: z.string(),
  channel_id: z.string(),
  thread_id: z.string(),
  contact_id: z.string(),
  state: z.enum(HELD_REPLY_STATES),
  draft_text: untrusted(z.string(), { source: 'assistant' }),
  edited_text: untrusted(z.string(), { source: 'operator' }).nullable(),
  sent_text: untrusted(z.string(), { source: 'assistant' }).nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  expires_at: z.string(),
  sent_at: z.string().nullable(),
  dropped_at: z.string().nullable(),
  drop_reason: z.string().nullable(),
  // PANT-3807: its approval in Human Review and what happened when it was sent.
  review_state: z.enum(REVIEW_STATES).nullable(),
  review_request_id: z.string().nullable(),
  review_outcome: z.enum(REVIEW_OUTCOMES).nullable(),
  review_note: z.string().nullable(),
  review_at: z.string().nullable(),
  // s46-gate: why it was not sent, in Cardea's own words; and whether nobody knows that it went out.
  stop_reason: z.string().nullable(),
  send_unknown: z.boolean(),
  // s46-approve: a mail draft that is not in the mailbox: it is edited, dropped and approved here.
  kept_here: z.boolean(),
};

export const toRow = (r: StoredHeldReply) => ({
  id: r.id,
  session_id: r.sessionId,
  channel_id: r.channelId,
  thread_id: r.threadId,
  contact_id: r.contactId,
  state: r.state,
  draft_text: r.draftText,
  edited_text: r.editedText,
  sent_text: r.sentText,
  created_at: r.createdAt,
  updated_at: r.updatedAt,
  expires_at: r.expiresAt,
  sent_at: r.sentAt,
  dropped_at: r.droppedAt,
  drop_reason: r.dropReason,
  review_state: r.reviewState,
  review_request_id: r.reviewRequestId,
  review_outcome: r.reviewOutcome,
  review_note: r.reviewNote,
  review_at: r.reviewAt,
  stop_reason: r.stopReason,
  send_unknown: r.sendUnknown,
  kept_here: r.keptMail !== null,
});

const conversationLineSchema = z.strictObject({
  speaker: z.enum(['party', 'receptionist', 'operator']),
  text: untrusted(z.string(), { source: 'party' }),
  at: z.string(),
});

const listInput = z.strictObject({
  slug: slugField,
  state: z.enum(HELD_REPLY_STATES).optional().describe('filter by state: held, sent, or dropped'),
  limit: limitField,
});
const listOutput = z.strictObject({
  skipped: z.array(
    z.strictObject({
      channel: z.enum(['channel.gmail', 'channel.imap', 'channel.linkedin-paste']),
      thread: untrusted(z.string(), { source: 'party' }),
      reason: z.enum(['marked', 'campaign', 'unknown']),
      checked_at: z.string(),
    }),
  ),
  replies: z.array(z.strictObject(replyFields)),
});

export const repliesListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'replies.list',
  description: "List a receptionist's held replies (waiting, sent, or dropped), newest first.",
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, state, limit }) {
    const rows = await repliesServicesOf(ctx).list(ctx.home, slug, {
      ...(state === undefined ? {} : { state }),
      ...(limit === undefined ? {} : { limit }),
    });
    const skipped = (await repliesServicesOf(ctx).skipped?.(ctx.home, slug)) ?? [];
    return { replies: rows.map(toRow), skipped };
  },
};

const oneInput = z.strictObject({ slug: slugField, id: recordIdField });
const showOutput = z.strictObject({
  reply: z.strictObject(replyFields),
  conversation: z.array(conversationLineSchema),
  newer: z
    .array(z.strictObject({ channel: z.string(), at: z.string() }))
    .describe('what this person wrote after the reply was written, on any channel; read it before approving'),
  out: z
    .array(
      z.strictObject({
        channel: z.string(),
        at: z.string(),
        other_receptionist: z.boolean(),
        by_hand: z.boolean().describe('found in the mailbox: written there by hand, not by Cardea'),
        text: untrusted(z.string(), { source: 'assistant' }).nullable(),
      }),
    )
    .describe(
      'our messages to this person, on any channel, that have no answer yet; of another receptionist only the channel and the day',
    ),
  mail: z
    .strictObject({
      to: untrusted(z.string(), { source: 'party' }),
      subject: untrusted(z.string(), { source: 'party' }),
    })
    .nullable()
    .describe('who a mail draft kept in Cardea goes to, and its subject'),
  unread: z
    .array(z.string())
    .describe(
      'what could not be read or is not known, and what does not fit about a date in the text, a sentence each',
    ),
  yes: z
    .enum(YES_DOES)
    .nullable()
    .describe(
      'what approving does: sends it, writes it into the mailbox as a draft, nothing because it is approved in Human Review, or nothing because it is sent by hand',
    ),
  seen: z.string().nullable().describe('hand this to replies.approve to say that all of it was seen'),
});

export const repliesShowOperation: Operation<typeof oneInput, typeof showOutput> = {
  name: 'replies.show',
  description:
    'Show one held reply with its draft, edited and sent text, why it waits, what of ours is already out to this person, what could not be read, and the conversation lines as text (conversation text comes back under untrusted).',
  input: oneInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, id }) {
    const found = await repliesServicesOf(ctx).show(ctx.home, slug, id);
    if (found === undefined) throw new RefusedOperationError(`No held reply ${id}.`);
    return {
      reply: toRow(found.reply),
      conversation: (maySeeSensitive(ctx) ? found.conversation : []).map((line) => ({
        speaker: line.speaker,
        text: line.text,
        at: line.at,
      })),
      newer: found.newer.map(({ channelId, at }) => ({ channel: channelId, at })),
      out: found.out.map(({ channelId, at, other, words, byHand }) => ({
        channel: channelId,
        at,
        other_receptionist: other,
        by_hand: byHand === true,
        text: maySeeSensitive(ctx) ? words : null,
      })),
      mail:
        found.reply.keptMail === null || !maySeeSensitive(ctx)
          ? null
          : { to: found.reply.keptMail.to, subject: found.reply.keptMail.subject },
      unread: [...found.unread],
      yes: found.yes,
      seen: found.seen ?? null,
    };
  },
};

export const oneOutput = z.strictObject({ reply: z.strictObject(replyFields) });

const replyTextField = z.string().min(1, 'reply text cannot be empty').max(8000);

const editInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  text: replyTextField.describe('the edited reply text; the original draft is kept'),
});

export const repliesEditOperation: Operation<typeof editInput, typeof oneOutput> = {
  name: 'replies.edit',
  description: 'Edit a held reply before approving it; both the original draft and the edited text are kept.',
  input: editInput,
  output: oneOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, text }) {
    const res = await repliesServicesOf(ctx).edit(ctx.home, slug, id, text);
    if (!res.ok) throw new RefusedOperationError(res.reason);
    return { reply: toRow(res.reply) };
  },
};

const approveInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  text: replyTextField.optional().describe('optional edited text to send instead of the draft; both texts are kept'),
  seen: z
    .string()
    .max(4000)
    .regex(SEEN_MARK, 'not a mark from replies.show')
    .optional()
    .describe(
      'the mark from replies.show; without it a reply is refused when they wrote after it or a message of ours has no answer yet',
    ),
});

export const repliesApproveOperation: Operation<typeof approveInput, typeof oneOutput> = {
  name: 'replies.approve',
  description:
    'Approve a held reply and send it once on its channel. Approving twice sends once. Optional text overrides the draft while keeping both texts. Refused when the person wrote again after the reply was written, when a message of ours to them has no answer yet, or when something could not be read, unless seen carries the mark of replies.show, which lists all of it. A mail draft kept in Cardea is written and sent, or on a connection that only drafts written into the mailbox: the reply then stays held and stop_reason says so. A Gmail draft is sent as Gmail holds it, only while its connection is in approve_before_send or auto_screen, and only after the leak guard passes it; over MCP approving a Gmail draft is refused with the terminal command.',
  input: approveInput,
  output: oneOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, text, seen }) {
    // Mail leaves the operator's own mailbox: only the operator lets it go, never an MCP client (PANT-2940).
    if (ctx.via === 'mcp') {
      const found = await repliesServicesOf(ctx).show(ctx.home, slug, id);
      if (found !== undefined && /^channel\.gmail(:|$)/.test(found.reply.channelId)) {
        throw new RefusedOperationError(
          `Sending mail needs you: run cardea replies approve ${slug} ${id} in a terminal, or approve it on the Waiting replies screen.`,
        );
      }
    }
    const res = await repliesServicesOf(ctx).approve(ctx.home, slug, id, text, seen === undefined ? {} : { seen });
    if (!res.ok) throw new RefusedOperationError(res.reason);
    return { reply: toRow(res.reply) };
  },
};

export const repliesDropOperation: Operation<typeof oneInput, typeof oneOutput> = {
  name: 'replies.drop',
  description: 'Drop a held reply without sending anything.',
  input: oneInput,
  output: oneOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id }) {
    const res = await repliesServicesOf(ctx).drop(ctx.home, slug, id);
    if (!res.ok) throw new RefusedOperationError(res.reason);
    return { reply: toRow(res.reply) };
  },
};

export const REPLIES_OPERATIONS = [
  repliesListOperation,
  repliesShowOperation,
  repliesApproveOperation,
  repliesEditOperation,
  repliesDropOperation,
] as const;
