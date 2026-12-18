// Who a session's replies go to, and how inbound triage routed the message that opened it (S13.5
// PANT-2938, S13.7b PANT-2985). A channel hands these to `ConversationHost.begin`: the identity as the
// channel verified it (a mail From with the receiving server's DMARC result), the route as the code
// router picked it. Neither carries anything the other party wrote beyond their address.
import type { TriageRoute } from '../triage/types.js';

/** DMARC results as RFC 8601 names them, plus `unknown` when no result was recorded. */
export const DMARC_RESULTS = ['pass', 'fail', 'none', 'neutral', 'temperror', 'permerror', 'unknown'] as const;
export type DmarcResult = (typeof DMARC_RESULTS)[number];

/** What the receiving mail server recorded about one message's From domain. */
export interface MailAuthentication {
  dmarc: DmarcResult;
  /** The domain the DMARC result is for (`header.from=`), when the server named it. */
  dmarcDomain?: string;
}

/** The recipient of an outbound text, as the channel knows them. */
export type RecipientIdentity =
  | {
      kind: 'mail';
      /** The From address of the message being answered. */
      address: string;
      /** Absent when the message carried no authentication result: never verified. */
      authentication?: MailAuthentication;
    }
  | { kind: 'unknown' };

/**
 * The route inbound triage picked for the message a session opened on (PANT-2985). Only
 * `escalate_or_book` may be offered a booking; `seller` is set under `rolodex_or_deflect` for a pitch.
 */
export interface InboundRoute {
  route: TriageRoute;
  seller: boolean;
}
