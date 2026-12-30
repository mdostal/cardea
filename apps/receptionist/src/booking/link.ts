// A one-use booking link for a caller who would rather choose a time themselves (PANT-2727).
//
// The link is never read aloud: it goes to the address the caller confirmed after it was read back to
// them, through a `LinkSender`. Sending is its own adapter, so the way it reaches the caller (mail, a
// text message) can change without touching the conversation.

import type { SendPermit } from '../contracts/outgoing.js';

/** One link to deliver. `to` is an address the caller confirmed; `url` comes from the booking provider. */
export interface BookingLinkMessage {
  to: string;
  url: string;
  expiresAt?: string;
  /** The caller's name as they said it: untrusted data, for the greeting only. */
  name: string;
}

/** Delivers a booking link to the caller. Throws when it could not be handed over. */
export interface LinkSender {
  /** Spends `permit` (`handOver` with `calendarText('link', message)`) before it hands the message over. */
  send(message: BookingLinkMessage, signal: AbortSignal, permit: SendPermit): Promise<void>;
}

/** How long a link stays valid when the provider takes an expiry. */
export const LINK_VALID_HOURS = 48;

export const LINK_SENT =
  'I have sent a booking link to the address you confirmed. It works once, so you can choose the time that suits you best.';
export const LINK_ALREADY_SENT =
  'I have already sent you a booking link on this call. If it does not arrive, I can take a message instead.';
export const LINK_NOT_SENT =
  'I could not send the booking link just now. I have noted that you asked for one, and you will hear back.';
export const LINK_UNAVAILABLE =
  'I cannot send a booking link right now, but I can offer you one of the free times, or take a message.';
export const LINK_NEEDS_EMAIL =
  'Without an email address I cannot send you a link. I can offer you one of the free times instead, or take a message.';
