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

/** The ask after a seller was heard out (PANT-3540): the page goes on file, and nothing is agreed or promised. */
export const ONE_PAGER_SELLER_SUBJECT = 'Your offer: could you send a one-page summary?';

export const ONE_PAGER_SELLER_WORDING = [
  'Hi {name},',
  '',
  'Thank you for telling us about your offer. Could you send a one-page summary: what it is, what it costs, and how it would work?',
  '',
  'We keep it on file and come back to you if it fits. A reply to this email with the page attached or linked is perfect.',
  '',
  'Thank you!',
].join('\n');

export const ONE_PAGER_SELLER_REASON = 'Asked for a one-page summary after hearing a seller out';

export interface OnePagerRequest {
  to: string;
  name?: string | undefined;
  connection?: string | undefined;
  subject?: string | undefined;
  wording?: string | undefined;
  reason?: string | undefined;
}

/** The one-person dispatch that holds the ask as a draft. */
export function onePagerList(request: OnePagerRequest): DispatchList {
  return {
    source: ONE_PAGER_SOURCE,
    channel: 'email',
    ...(request.connection === undefined ? {} : { connection: request.connection }),
    reason: request.reason ?? ONE_PAGER_REASON,
    subject: request.subject ?? ONE_PAGER_SUBJECT,
    wording: request.wording ?? ONE_PAGER_WORDING,
    context: [],
    people: [{ ref: 'partner', address: request.to, ...(request.name === undefined ? {} : { name: request.name }) }],
  };
}
