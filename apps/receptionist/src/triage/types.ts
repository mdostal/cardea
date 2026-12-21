// Inbound triage types (PANT-2942, S13.7, grill answers G12, G23, G28). Triage reads one inbound
// message, finds vetting signals in code and picks one of four routes. Everything in `TriageInput`
// except `contact` came from outside: it is data to look at, never an instruction.

/** The four routes. The router in code picks one; a model never does. */
export const TRIAGE_ROUTES = [
  'quarantine_scam',
  'rolodex_or_deflect',
  'request_context_first',
  'escalate_or_book',
] as const;
export type TriageRoute = (typeof TRIAGE_ROUTES)[number];

/** A mail authentication result as Authentication-Results reports it; absent when not reported. */
export const AUTH_RESULTS = ['pass', 'fail', 'softfail', 'neutral', 'none', 'temperror', 'permerror'] as const;
export type AuthResult = (typeof AUTH_RESULTS)[number];

export interface MailAuth {
  spf?: AuthResult;
  dkim?: AuthResult;
  dmarc?: AuthResult;
  /** The domain DMARC was evaluated for (`header.from`); a pass for another domain is not a pass. */
  dmarcDomain?: string;
}

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/**
 * The operator's working hours, as the calendar policy (PANT-2938) states them. `start` and `end` are
 * `HH:MM` in `timeZone` (IANA), the same on each day in `days`.
 */
export interface TriageWorkingHours {
  timeZone: string;
  days: readonly Weekday[];
  start: string;
  end: string;
}

/** One inbound message, narrowed to what vetting reads. */
export interface TriageInput {
  channel: { id: string; kind: 'message' | 'live' };
  /** The thread (or conversation) id on the channel. */
  thread: string;
  /** The channel's id for this one message, when it has one. */
  messageId?: string;
  from: { address: string; displayName?: string };
  subject?: string;
  body: string;
  auth?: MailAuth;
  /** ISO 8601. */
  receivedAt: string;
  /** The sender's UTC offset in minutes (from the Date header), east positive. */
  senderUtcOffsetMinutes?: number;
  /**
   * Set only when the sender's address matches a contact identity the operator stored, with that
   * contact's knowledge level. It is not verified by itself: see `verifiedSender`.
   */
  contact?: { level: string };
  /** The operator's working hours, when the policy sets them. */
  workingHours?: TriageWorkingHours;
}

/** The signals triage finds. Scam signals alone may quarantine (G28). */
export const SCAM_SIGNALS = ['impersonation', 'fraud_domain', 'harvesting'] as const;
export const CONTEXT_SIGNALS = [
  'role_mismatch',
  'missing_compensation',
  'missing_scope',
  'time_zone_conflict',
  'young_domain',
  'auth_failed',
] as const;
/**
 * `networking` (PANT-2996): a vendor or peer who wants to be on the operator's radar or swap referrals
 * and asks for no purchase. It files to the contacts sink; it is never handed to the pitch controller.
 */
export const DEFLECT_SIGNALS = ['seller', 'agency', 'networking'] as const;
export const TRIAGE_SIGNALS = [...SCAM_SIGNALS, ...CONTEXT_SIGNALS, ...DEFLECT_SIGNALS] as const;
export type ScamSignal = (typeof SCAM_SIGNALS)[number];
export type TriageSignal = (typeof TRIAGE_SIGNALS)[number];

/** Why a signal was raised: fixed words from code, never text from the message. */
export interface FoundSignal {
  signal: TriageSignal;
  /** Which check raised it: `rules` or the one `classifier` call. */
  by: 'rules' | 'classifier';
  note: string;
}

/** Why a message is held, as `triage.routed` carries it: an id the operator's surfaces show as its note. */
export const HELD_WHY = ['lookup_failed', 'triage_failed'] as const;
export type HeldWhy = (typeof HELD_WHY)[number];

/** Whether the one classification call ran. */
export type ClassifierUse = 'not_needed' | 'used' | 'failed' | 'unavailable';

export interface TriageDecision {
  route: TriageRoute;
  /** True when the operator must decide first (HOLD_FOR_REVIEW): a lookup failed. Never a quarantine. */
  held: boolean;
  signals: readonly FoundSignal[];
  /** Fixed notes for the operator, e.g. why the message is held. */
  notes: readonly string[];
  /** G12: DMARC passed for the From domain and the address matches a stored contact identity. */
  verified: boolean;
  /**
   * Under rolodex_or_deflect: hand the conversation to the pitch controller (D62). False for a soft
   * networker (PANT-2996), who is filed as a contact and wrapped up warmly instead of declined.
   */
  seller: boolean;
  /** Under rolodex_or_deflect: a soft networker to file as a contact with no calendar time (PANT-2996). */
  networking: boolean;
  classifier: ClassifierUse;
  /** A quarantined message is never answered or booked; nothing else is drafted while held. */
  mayDraft: boolean;
}
