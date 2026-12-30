// Runs Human Review for one receptionist in the running service (PANT-3807): every held reply whose kind
// needs an approval is filed, followed and, once approved, sent exactly once through its channel. Nothing
// runs while no `human_review` kind is on; the approvals adapter is opened only when one is.
import type { ApprovedReply } from '../channels/text/runner.js';
import type { ApprovalsClient, HeldDraftContent } from '../contracts/send-approvals.js';
import { NotSentError } from '../contracts/send-approvals.js';
import { type ReviewSender, reviewHeldReplies } from '../replies/review.js';
import { cardeaSends, type RepliesServiceDeps } from '../replies/service.js';
import { readShown } from '../replies/shown.js';
import type { SendHow, StoredHeldReply } from '../replies/store.js';
import { readSettings } from '../settings/service.js';
import { openReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import type { HomeRuntime } from './adapters.js';
import type { ChannelInstance } from './connected-channels.js';

export interface HumanReviewWorkDeps {
  home: HomePath;
  slug: Slug;
  open(): HomeRuntime;
  instance(channelId: string): ChannelInstance | undefined;
  mailConnections: RepliesServiceDeps['mailConnections'];
  notify(text: string): Promise<void>;
  now(): Date;
}

/**
 * Reads and sends a held reply through the channel running it. A channel that is not running is refused
 * (`NotSentError`), so its reply is read again once it runs: what it would send is not known meanwhile.
 */
export function channelReviewSender(instance: (channelId: string) => ChannelInstance | undefined): ReviewSender {
  const running = (reply: StoredHeldReply): ChannelInstance => {
    const found = instance(reply.channelId);
    if (found === undefined) throw new NotSentError(`Channel ${reply.channelId} is not running.`);
    return found;
  };
  return {
    async content(reply): Promise<HeldDraftContent> {
      const channel = running(reply);
      if (channel.heldDraft !== undefined) return channel.heldDraft(reply.id);
      return { text: reply.editedText ?? reply.draftText, to: [reply.contactId] };
    },
    async send(reply, approved, how) {
      const channel = running(reply);
      if (channel.sendApproved !== undefined) return channel.sendApproved(reply.id, approved, how);
      if (channel.sendHeld !== undefined)
        throw new NotSentError('This channel can only send its draft as it holds it.');
      if (channel.sendReply === undefined) throw new NotSentError(`Channel ${reply.channelId} cannot send.`);
      return channel.sendReply(approvedReply(reply, approved.text, how));
    },
  };
}

/** A held reply as its channel sends it. */
export const approvedReply = (reply: StoredHeldReply, text: string, how: SendHow = {}): ApprovedReply => ({
  id: reply.id,
  thread: { id: reply.threadId },
  contactId: reply.contactId,
  text,
  ...(reply.inReplyTo === null ? {} : { inReplyTo: reply.inReplyTo }),
  ...how,
});

/** One pass for one receptionist; the dispatch ticker runs it every few seconds. */
export async function workHumanReview(deps: HumanReviewWorkDeps): Promise<void> {
  const opened = await openReceptionistFile(deps.home, deps.slug);
  let runtime: HomeRuntime | undefined;
  try {
    const store = opened.store;
    const { document } = await readSettings(store);
    const on = document.human_review;
    if (on?.reply !== true && on?.new_message !== true) return;
    let client: ApprovalsClient | undefined;
    const choice = document.adapters.send_approvals;
    if (choice) {
      runtime = deps.open();
      const resolved = await runtime.resolver.get(deps.slug, 'send_approvals').catch(() => undefined);
      if (resolved?.ok === true && resolved.adapterId === choice.id) client = resolved.instance as ApprovalsClient;
    }
    await reviewHeldReplies(store, {
      client,
      sender: channelReviewSender(deps.instance),
      shown: (reply) => readShown(store, reply, { serving: true, now: deps.now().getTime() }),
      sendsHere: (reply) => cardeaSends(store, deps.slug, reply.id, deps.mailConnections),
      notify: deps.notify,
      resume: (reply) => deps.instance(reply.channelId)?.resumeHeldReply?.(reply.sessionId),
      now: deps.now,
    });
  } finally {
    await opened.close();
    await runtime?.close();
  }
}
