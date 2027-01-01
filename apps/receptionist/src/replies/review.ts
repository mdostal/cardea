// Human Review before Cardea sends in the owner's name (PANT-3807, cardea#726). With `human_review.<kind>` on,
// a held reply or new message that Cardea itself would send is filed with the approvals service: its exact
// text, recipients and conversation. It goes out only after an approval for that exact text, only once, and
// only while nothing new was heard in the conversation; what came of it is reported back. The owner is told
// through the operator's notices only, never in the conversation with the outside person. With the settings
// off, nothing here runs and held replies are approved as before.
import { DM } from '../adapters/channel/dm-bridge.js';
import { LINKEDIN } from '../adapters/channel/linkedin-paste.js';
import { SendUnknownError, StoppedError } from '../contracts/outgoing.js';
import {
  type ApprovalAsk,
  type ApprovalElsewhere,
  ApprovalError,
  type ApprovalOutcome,
  type ApprovalStatus,
  type ApprovalsClient,
  type ApprovedContent,
  type HeldDraftContent,
  NotSentError,
  TOO_MUCH_OPEN,
} from '../contracts/send-approvals.js';
import { threadKey } from '../outgoing/record.js';
import type { HumanReviewKind } from '../settings/protected.js';
import { readSettings } from '../settings/service.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { Store } from '../store/sqlite.js';
import { readConversationLines } from './conversation.js';
import {
  claimReviewUse,
  contentHashOf,
  forgetReview,
  NO_THREAD,
  type ReviewRecord,
  reviewOf,
  setReview,
  textHashOf,
  threadStateOf,
} from './review-store.js';
import type { Shown } from './shown.js';
import {
  claimHeldReplyForSend,
  dropHeldReply,
  getHeldReply,
  listHeldReplies,
  markHeldReplySent,
  type ReviewState,
  releaseHeldReplyClaim,
  type SendHow,
  type StoredHeldReply,
  settleFailedSend,
} from './store.js';
import { tidyReply } from './tidy.js';

/** Why `replies.approve` refuses a reply that waits for Human Review. */
export const HUMAN_REVIEW_REASON = 'This reply waits for an approval in Human Review; approve it there.';

/** The most conversation messages filed with one request (the service takes fifty). */
const THREAD_MESSAGES = 50;

/** A new message a dispatch composed, or a reply to a message heard. */
export const reviewKindOf = (reply: Pick<StoredHeldReply, 'inReplyTo'>): HumanReviewKind =>
  reply.inReplyTo?.startsWith('dispatch:') ? 'new_message' : 'reply';

/** Channels where the owner sends by hand (mailbox drafts, pasted messages) never go through Cardea. */
export const cardeaMaySend = (channelId: string): boolean =>
  channelId !== DM && channelId !== LINKEDIN && !/^channel\.imap(:|$)/.test(channelId);

/** Whether a held reply of this kind on this channel needs an approval in Human Review before Cardea sends it. */
export async function reviewNeeded(
  store: Store,
  reply: Pick<StoredHeldReply, 'inReplyTo' | 'channelId'>,
): Promise<boolean> {
  if (!cardeaMaySend(reply.channelId)) return false;
  const { document } = await readSettings(store);
  return document.human_review?.[reviewKindOf(reply)] === true;
}

/** How one channel files and sends a held reply. */
export interface ReviewSender {
  /** What would be sent and to whom, as the channel holds it now (Gmail: the draft as Gmail holds it). */
  content(reply: StoredHeldReply): Promise<HeldDraftContent>;
  /** Sends exactly `approved`; a refusal before anything left is a `NotSentError`. */
  /** `how.seen`: the mark of what the request showed; the approval counts on top of that and nothing later. */
  send(reply: StoredHeldReply, approved: HeldDraftContent, how?: SendHow): Promise<{ text: string }>;
}

export interface ReviewDeps {
  /** The receptionist's approvals adapter; undefined when none is set or it cannot be made. */
  client: ApprovalsClient | undefined;
  sender: ReviewSender;
  /** What of ours is out to this person and what they wrote since, to be filed with the request (s46-approve). */
  shown?(reply: StoredHeldReply): Promise<Shown>;
  /** Whether Cardea sends this reply on approval now (a Gmail connection may only draft). */
  sendsHere?(reply: StoredHeldReply): Promise<boolean>;
  /** Tells the owner through the operator's notices; never the conversation with the outside person. */
  notify?(text: string): Promise<void>;
  resume?(reply: StoredHeldReply): void;
  now(): Date;
}

const codeOf = (error: unknown): string => (error instanceof ApprovalError ? error.code : 'error');
const unreachable = (error: unknown): boolean => error instanceof ApprovalError && error.code === 'unreachable';

/** The account a request names: the connection's own account, or the channel when it has none. */
const accountOf = (channelId: string): string => channelId.slice(channelId.indexOf(':') + 1) || channelId;

/**
 * Moves every held reply that needs an approval one step on: files it, follows the request, and sends
 * it once approved. Safe to run from several ticks at once; each step is claimed before it acts.
 */
export async function reviewHeldReplies(store: Store, deps: ReviewDeps): Promise<void> {
  const { document } = await readSettings(store);
  const on = document.human_review;
  if (on?.reply !== true && on?.new_message !== true) return;
  for (const reply of await listHeldReplies(store, { state: 'held', limit: 200 })) {
    if (!(await reviewNeeded(store, reply))) continue;
    if (deps.sendsHere && !(await deps.sendsHere(reply))) continue;
    await reviewOne(store, reply, deps);
  }
}

async function reviewOne(store: Store, reply: StoredHeldReply, deps: ReviewDeps): Promise<void> {
  const record = await reviewOf(store, reply.id);
  if (record === undefined) return;
  // Settled: denied, used, sent or refused for good. A new text asks again (below); nothing else does.
  if (record.state === 'used' || record.state === 'done') return;
  let content: HeldDraftContent;
  try {
    content = await deps.sender.content(reply);
  } catch {
    // Read again next time: a mailbox that did not answer once says nothing about the draft. A request
    // already filed keeps waiting; nothing is sent until the draft is read and matches it.
    if (record.state === null || record.state === 'unavailable')
      await move(store, reply, record, deps, 'unavailable', 'the draft could not be read in the mailbox.');
    return;
  }
  const textHash = contentHashOf(content);
  // Human Review holds text only: a draft with an attachment is never filed, and never sent on an approval.
  if ((content.attachments ?? 0) > 0) {
    await move(store, reply, record, deps, 'refused', 'the draft carries an attachment; remove it to ask again', {
      textHash,
    });
    return;
  }
  // Asked once per exact text. Only an unreachable service is tried again for the same text; a refusal,
  // a stale draft, a changed conversation or an expired request waits for a new text.
  if (record.state === null || record.textHash !== textHash || record.state === 'unavailable') {
    await ask(store, reply, record, content, textHash, deps);
    return;
  }
  if (record.state === 'asked') await follow(store, reply, record, content, deps);
}

/** Files the exact text with the approvals service, or says why it could not. */
async function ask(
  store: Store,
  reply: StoredHeldReply,
  record: ReviewRecord,
  content: HeldDraftContent,
  textHash: string,
  deps: ReviewDeps,
): Promise<void> {
  // A request stops counting once a new message arrives; one that already arrived is never asked for.
  const kind = reviewKindOf(reply);
  const heard = await threadStateOf(store, reply.channelId, reply.threadId);
  // One the check before sending held back is filed again with what came since, which the approver then sees.
  if (kind === 'reply' && reply.stopReason === null && reply.inReplyTo !== null && heard.newerThan(reply.inReplyTo)) {
    await move(store, reply, record, deps, 'stale', 'A newer message arrived in the conversation.', { textHash });
    return;
  }
  if (deps.client === undefined) {
    await move(store, reply, record, deps, 'unavailable', 'No approvals service is set up.', { textHash });
    return;
  }
  const shown = await deps.shown?.(reply);
  if (shown !== undefined && shown.seen === undefined) {
    // Its yes could not name what is out, so nothing would leave: asked once it can be read.
    await move(store, reply, record, deps, 'unavailable', shown.unread[0] ?? 'the record could not be read.', {
      textHash,
    });
    return;
  }
  const lines = await conversationOf(store, reply, kind);
  // A follow-up of a dispatch is written into the thread of the earlier mail: that conversation is filed with
  // it, and a reply there makes its approval stop counting. Only a first mail in a new thread has none.
  const inThread = kind === 'reply' || (reply.threadId !== '' && (lines.length > 0 || heard.any));
  const elsewhere = shown === undefined ? undefined : elsewhereOf(shown);
  // Another list of what is out is another request, for the same text too.
  const beside = elsewhere !== undefined && elsewhere.unanswered.length + elsewhere.newer.length > 0;
  const request: ApprovalAsk = {
    // One that came back after its approval was used needs an approval of its own, for the same text too.
    key: `${reply.id}:${textHash.slice(0, 16)}${reply.stopReason === null ? '' : `:${Date.parse(reply.updatedAt).toString(36)}`}${beside ? `:${textHashOf(JSON.stringify(elsewhere)).slice(0, 8)}` : ''}`,
    channel: reply.channelId.slice(0, 60),
    account: accountOf(reply.channelId).slice(0, 200),
    to: content.to.length > 0 ? content.to.slice(0, 50) : [reply.contactId],
    ...(content.subject === undefined ? {} : { subject: content.subject }),
    body: content.text,
    why:
      kind === 'reply'
        ? `Cardea drafted this reply to a message on ${reply.channelId}.`
        : inThread
          ? `Cardea drafted this follow-up in an earlier conversation on ${reply.channelId}.`
          : `Cardea drafted this new message for a dispatch on ${reply.channelId}.`,
    contactType: 'other',
    ...(elsewhere === undefined ? {} : { elsewhere }),
    ...(inThread
      ? {
          thread: {
            id: reply.threadId,
            state: heard.state,
            // The service's `unanswered`: the owner's side wrote last and nobody answered since.
            unanswered:
              (shown?.out.length ?? 0) > 0 || (lines.length > 0 && lines[lines.length - 1]?.speaker !== 'party'),
            messages: lines.slice(-THREAD_MESSAGES).map((line) => ({
              from: line.speaker === 'party' ? 'them' : line.speaker,
              at: line.at,
              text: line.text.slice(0, 20_000),
              mine: line.speaker !== 'party',
            })),
          },
        }
      : {}),
  };
  let status: ApprovalStatus;
  try {
    status = await deps.client.ask(request);
  } catch (error) {
    if (unreachable(error)) {
      await move(store, reply, record, deps, 'unavailable', 'Human Review could not be reached.', { textHash });
    } else {
      // Never filed: it is asked as soon as everything its yes would count for can be shown.
      if (codeOf(error) === TOO_MUCH_OPEN)
        await move(
          store,
          reply,
          record,
          deps,
          'unavailable',
          'more messages are open with this person than one request can show. It is asked as soon as they answer. Or drop this reply, or turn Human Review off for this kind under Settings: then Waiting replies shows all of it, and you approve it there.',
          { textHash },
        );
      else
        await move(store, reply, record, deps, 'refused', `Human Review refused the request (${codeOf(error)}).`, {
          textHash,
        });
    }
    return;
  }
  await setReview(store, reply.id, {
    state: 'asked',
    requestId: status.requestId,
    requestHash: status.requestHash,
    textHash,
    threadState: inThread ? heard.state : NO_THREAD,
    outcome: null,
    note: null,
    seen: shown?.seen ?? null,
    now: deps.now(),
  });
  await deps.notify?.(`A ${kindWords(kind)} waits for your approval in Human Review (${reply.id}).`);
}

/** Follows a filed request: an approval sends it once; anything else is recorded. */
async function follow(
  store: Store,
  reply: StoredHeldReply,
  record: ReviewRecord,
  content: HeldDraftContent,
  deps: ReviewDeps,
): Promise<void> {
  const client = deps.client;
  if (client === undefined || record.requestId === null) {
    await move(store, reply, record, deps, 'unavailable', 'No approvals service is set up.');
    return;
  }
  let status: ApprovalStatus;
  try {
    status = await client.status(record.requestId);
    // The approver edited the text there: the edited text is its own request, approved on its own.
    for (let hops = 0; status.state === 'replaced' && status.replacedBy !== undefined && hops < 5; hops++) {
      status = await client.status(status.replacedBy);
    }
  } catch (error) {
    if (unreachable(error)) return; // Asked again next time; nothing is sent meanwhile.
    await move(store, reply, record, deps, 'refused', `Human Review refused the request (${codeOf(error)}).`);
    return;
  }
  if (status.requestId !== record.requestId || status.requestHash !== record.requestHash) {
    await setReview(store, reply.id, {
      state: 'asked',
      requestId: status.requestId,
      requestHash: status.requestHash,
      now: deps.now(),
    });
  }
  switch (status.state) {
    case 'pending':
    case 'replaced':
      return;
    case 'denied': {
      await setReview(store, reply.id, { state: 'denied', now: deps.now() });
      const dropped = await dropHeldReply(store, reply.id, { reason: 'human_review_denied', now: deps.now() });
      await deps.notify?.(
        `You declined ${kindWords(reviewKindOf(reply))} ${reply.id} in Human Review; it was not sent.`,
      );
      if (dropped.ok) deps.resume?.(dropped.reply);
      return;
    }
    case 'expired':
    case 'cancelled':
    case 'used':
      await move(store, reply, record, deps, status.state === 'used' ? 'refused' : status.state, undefined);
      return;
    case 'approved':
      await sendApproved(store, reply, status, content, deps, client);
      return;
  }
}

/** Uses the approval once and sends exactly what it holds; the result goes back to Human Review. */
async function sendApproved(
  store: Store,
  reply: StoredHeldReply,
  status: ApprovalStatus,
  content: HeldDraftContent,
  deps: ReviewDeps,
  client: ApprovalsClient,
): Promise<void> {
  // A text changed since it was asked for is asked for again, never sent on the old approval.
  const current = await reviewOf(store, reply.id);
  if (current === undefined || current.textHash !== contentHashOf(content)) return;
  const heardNow = await threadStateOf(store, reply.channelId, reply.threadId);
  // Filed as a new conversation: anything heard in its thread since means the approval no longer counts.
  if (current.threadState === NO_THREAD && heardNow.any) {
    await setReview(store, reply.id, {
      state: 'thread_changed',
      note: 'A message arrived in the conversation before it was sent.',
      now: deps.now(),
    });
    await deps.notify?.(
      `A new message arrived before ${reply.id} was sent, so its approval no longer counts. Nothing was sent.`,
    );
    return;
  }
  const threadNow = current.threadState === NO_THREAD ? NO_THREAD : heardNow.state;
  if (!(await claimReviewUse(store, reply.id, status.requestId, deps.now()))) return;
  let approved: ApprovedContent;
  try {
    approved = await client.use(status.requestId, status.requestHash, threadNow);
  } catch (error) {
    if (unreachable(error)) {
      // Not used there either: it can be used next time.
      await setReview(store, reply.id, { state: 'asked', now: deps.now() });
      return;
    }
    const code = codeOf(error);
    const state: ReviewState = code === 'thread-changed' ? 'thread_changed' : 'refused';
    await setReview(store, reply.id, {
      state,
      note: `Human Review would not hand out the approval (${code}).`,
      now: deps.now(),
    });
    await deps.notify?.(
      state === 'thread_changed'
        ? `A new message arrived before ${reply.id} was sent, so its approval no longer counts. Nothing was sent.`
        : `Human Review would not release the approval for ${reply.id} (${code}). Nothing was sent.`,
    );
    return;
  }
  const claim = await claimHeldReplyForSend(store, reply.id, { now: deps.now() });
  if (!claim.ok) {
    await report(store, reply, client, 'failed', `Not sent: ${claim.reason}`, deps);
    return;
  }
  const exact: HeldDraftContent = {
    text: approved.body,
    to: approved.to,
    ...(approved.subject === undefined ? {} : { subject: approved.subject }),
  };
  let sent: { text: string };
  try {
    sent = await deps.sender.send(claim.reply, exact, current.seen === null ? {} : { seen: current.seen });
  } catch (error) {
    if (error instanceof StoppedError) {
      // The check before sending held it back: the reply stays, and is filed again with what is out now.
      await settleFailedSend(store, reply.id, error, deps.now());
      await report(store, reply, client, 'failed', error.message, deps);
      await forgetReview(store, reply.id);
      return;
    }
    if (error instanceof SendUnknownError) {
      await settleFailedSend(store, reply.id, error, deps.now());
      await report(store, reply, client, 'unknown', error.message, deps);
      deps.resume?.(claim.reply);
      return;
    }
    if (error instanceof NotSentError) {
      await releaseHeldReplyClaim(store, reply.id, deps.now());
      await dropHeldReply(store, reply.id, { reason: 'human_review_not_sent', now: deps.now() });
      await report(store, reply, client, 'failed', `Not sent: ${error.message}`, deps);
      deps.resume?.(claim.reply);
      return;
    }
    // It may have left before the error: never sent again, and reported as unknown.
    const at = deps.now().toISOString();
    const salt = await ensureContactSalt(store);
    await store.transaction(async (tx) => {
      await tx.run(
        "update held_replies set state = 'dropped', dropped_at = ?, drop_reason = 'human_review_send_unknown', updated_at = ? where id = ? and state = 'sending'",
        [at, at, reply.id],
      );
      await tidyReply(tx, salt, reply.id);
    });
    await report(store, reply, client, 'unknown', `The send may or may not have gone out: ${messageOf(error)}`, deps);
    deps.resume?.(claim.reply);
    return;
  }
  const done = await markHeldReplySent(store, reply.id, sent.text, deps.now());
  await report(store, reply, client, 'sent', undefined, deps);
  deps.resume?.(done);
}

/** Reports what came of an approval to Human Review and keeps it on the held reply for its history. */
async function report(
  store: Store,
  reply: StoredHeldReply,
  client: ApprovalsClient,
  outcome: ApprovalOutcome,
  note: string | undefined,
  deps: ReviewDeps,
): Promise<void> {
  const record = await reviewOf(store, reply.id);
  let reported = '';
  if (record?.requestId) {
    try {
      await client.result(record.requestId, outcome, note?.slice(0, 500));
    } catch (error) {
      reported = ` It could not be reported to Human Review (${codeOf(error)}).`;
    }
  }
  await setReview(store, reply.id, {
    state: 'done',
    outcome,
    note: ((note ?? '') + reported).trim() || null,
    now: deps.now(),
  });
  if (outcome !== 'sent') {
    await deps.notify?.(
      outcome === 'failed'
        ? `Approved ${kindWords(reviewKindOf(reply))} ${reply.id} was not sent.${note ? ` ${note}` : ''}`
        : `Approved ${kindWords(reviewKindOf(reply))} ${reply.id} may or may not have been sent; it will not be retried.`,
    );
  }
}

/** Records a state that sends nothing, and tells the owner once when it is new. */
async function move(
  store: Store,
  reply: StoredHeldReply,
  record: ReviewRecord,
  deps: ReviewDeps,
  state: ReviewState,
  note: string | undefined,
  extra: { textHash?: string } = {},
): Promise<void> {
  const fresh = await getHeldReply(store, reply.id);
  if (fresh?.state !== 'held') return;
  const textChanged = extra.textHash !== undefined && extra.textHash !== record.textHash;
  await setReview(store, reply.id, {
    state,
    ...(note === undefined ? {} : { note }),
    ...(extra.textHash === undefined ? {} : { textHash: extra.textHash }),
    ...(state === 'unavailable' || state === 'stale' ? { requestId: null, requestHash: null } : {}),
    now: deps.now(),
  });
  if (record.state === state && !textChanged) return;
  await deps.notify?.(noticeOf(state, reply, note));
}

function noticeOf(state: ReviewState, reply: StoredHeldReply, note: string | undefined): string {
  const what = `${kindWords(reviewKindOf(reply))} ${reply.id}`;
  switch (state) {
    case 'unavailable':
      return `Human Review is needed before ${what} is sent, but ${note ?? 'it could not be reached'} Nothing was sent.`;
    case 'stale':
      return `A newer message arrived before ${what} was filed for approval. Nothing was sent.`;
    case 'expired':
      return `The approval request for ${what} expired in Human Review. Nothing was sent.`;
    case 'cancelled':
      return `The approval request for ${what} was cancelled in Human Review. Nothing was sent.`;
    default:
      return `${what} was not filed for approval: ${note ?? state}. Nothing was sent.`;
  }
}

/**
 * The conversation filed with a request: what the recording policy kept of it, and for a new message also the
 * earlier mails Cardea sent in the same thread (a dispatch's first mail, when this is its follow-up).
 */
async function conversationOf(store: Store, reply: StoredHeldReply, kind: HumanReviewKind) {
  const kept = await readConversationLines(store, reply);
  if (kind === 'reply' || reply.threadId === '') return kept;
  const earlier = await store.all<{ text: string; at: string }>(
    `SELECT sent_text AS text, sent_at AS at FROM held_replies
      WHERE channel_id = ? AND thread_id IN (?, ?) AND id <> ? AND state = 'sent' AND sent_text IS NOT NULL
      ORDER BY sent_at`,
    [
      reply.channelId,
      reply.threadId,
      threadKey(await ensureContactSalt(store), reply.channelId, reply.threadId),
      reply.id,
    ],
  );
  return [...earlier.map((line) => ({ speaker: 'receptionist' as const, ...line })), ...kept].sort((a, b) =>
    a.at < b.at ? -1 : a.at > b.at ? 1 : 0,
  );
}

/** What the approver has to know beside the thread: our own messages that wait for an answer, and theirs elsewhere. */
function elsewhereOf({ out, newer, unread }: Shown): ApprovalElsewhere {
  return {
    unanswered: out.map(({ channelId: channel, at, other, words }) => ({
      channel,
      at,
      byAnother: other,
      ...(words === null ? {} : { text: words }),
    })),
    // Those in its own conversation too: their words may not be kept, and the yes counts for them.
    newer: newer.map(({ channelId: channel, at }) => ({ channel, at })),
    unread,
  };
}

const kindWords = (kind: HumanReviewKind): string => (kind === 'reply' ? 'reply' : 'new message');

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
