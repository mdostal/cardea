// Asking a partner for a one-pager (PANT-3326, PANT-3315 part 2). Someone who wants to partner is asked
// for a one-pager by email from the receptionist's own mail connection. The ask is a dispatch of one
// person from the source `partner_intake`: the engine holds it as a draft, and it leaves only when the
// operator approves that draft (`replies.approve`) or sends it from the mailbox. No model writes it: the
// wording is the default below or the operator's own, with the person's name in it.
import type { DispatchList } from './types.js';

export const ONE_PAGER_SOURCE = 'partner_intake';

export const ONE_PAGER_SUBJECT = 'Partnering: could you send a one-pager?';

export const ONE_PAGER_WORDING = [
  'Hi {name},',
  '',
  'Thank you for your interest in partnering with us. Could you send a short one-pager about your company: what you do, who you serve, and how you see referrals working between us?',
  '',
  'A reply to this email with the page attached or linked is perfect.',
  '',
  'Thank you!',
].join('\n');

export const ONE_PAGER_REASON = 'Asked for a one-pager after a partnership enquiry';

/**
 * A seller who called is asked for a one-page summary of the offer (PANT-3530), from its own source so a
 * seller and a partner are never the same pipeline. It promises nothing: no reply, no meeting, no purchase.
 */
export const SELLER_ONE_PAGER_SOURCE = 'seller_intake';

export const SELLER_ONE_PAGER_SUBJECT = 'Your offer: could you send a one-page summary?';

export const SELLER_ONE_PAGER_WORDING = [
  'Hi {name},',
  '',
  'Thank you for calling about your offer. Could you send a one-page summary: what it is, who it is for, and what it costs?',
  '',
  'A reply to this email with the page attached or linked is perfect. We read every summary, but we cannot promise a reply.',
  '',
  'Thank you!',
].join('\n');

export const SELLER_ONE_PAGER_REASON = 'Asked for a one-page summary after a sales call';

export interface OnePagerRequest {
  to: string;
  name?: string | undefined;
  connection?: string | undefined;
  subject?: string | undefined;
  wording?: string | undefined;
  /** Who is asked: a partner (the default) or a seller who called (PANT-3530). */
  kind?: 'partner' | 'seller' | undefined;
  /** The call that asked, so the same call never holds two drafts. */
  listRef?: string | undefined;
}

/** The one-person dispatch that holds the ask as a draft. */
export function onePagerList(request: OnePagerRequest): DispatchList {
  const seller = request.kind === 'seller';
  return {
    source: seller ? SELLER_ONE_PAGER_SOURCE : ONE_PAGER_SOURCE,
    ...(request.listRef === undefined ? {} : { list_ref: request.listRef }),
    channel: 'email',
    ...(request.connection === undefined ? {} : { connection: request.connection }),
    reason: seller ? SELLER_ONE_PAGER_REASON : ONE_PAGER_REASON,
    subject: request.subject ?? (seller ? SELLER_ONE_PAGER_SUBJECT : ONE_PAGER_SUBJECT),
    wording: request.wording ?? (seller ? SELLER_ONE_PAGER_WORDING : ONE_PAGER_WORDING),
    context: [],
    people: [
      {
        ref: seller ? 'seller' : 'partner',
        address: request.to,
        ...(request.name === undefined ? {} : { name: request.name }),
      },
    ],
  };
}
