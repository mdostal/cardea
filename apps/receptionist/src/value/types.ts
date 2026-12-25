// The value rating (s21-value-rating, PANT-3402): a number from 0 to 100 on every new booking and mail
// thread, worked out in code from facts, with the reasons and the source of each one. Every fact name,
// note and weight here is fixed text from code; text that came from outside (a claim, a source page) is
// kept apart as untrusted data and never moves the number.

/**
 * Where a fact came from. Fewer than two of these on one rating marks it `thin`. `crm` is a CRM's suggestion
 * (s21-crm-gigradar); a CRM that did not answer adds a reason line but no source.
 */
export const VALUE_SOURCES = ['brief', 'request', 'history', 'crm'] as const;
export type ValueSource = (typeof VALUE_SOURCES)[number];

/** The one closed kind a model may give a request; anything else is `unknown` and worth nothing. */
export const REQUEST_KINDS = ['buy', 'hire', 'partner', 'advice', 'pitch_to_us', 'other'] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number] | 'unknown';

/** What a rating is about: a booking request or an inbound mail thread. */
export const VALUE_ITEM_KINDS = ['booking', 'thread'] as const;
export type ValueItemKind = (typeof VALUE_ITEM_KINDS)[number];

export interface ValueItemRef {
  kind: ValueItemKind;
  /** The connection of a thread; empty for a booking. */
  channel: string;
  /** The booking id, or the thread id on its connection. */
  id: string;
}

/** Every fact the rating can use. The note shown for each comes from `FACT_NOTES`, never from outside. */
export const VALUE_FACTS = [
  'brief_company_found',
  'brief_no_company_found',
  'request_work_domain',
  'request_free_mail',
  'request_no_address',
  'request_kind',
  'request_route_escalate',
  'request_route_context_first',
  'request_route_deflect',
  'request_seller',
  'request_verified_sender',
  'history_known_contact',
  'history_contact_level',
  'history_forwarded_before',
  'history_message_taken_before',
  'history_judge_high',
  'history_judge_low',
  'history_booked_before',
  'history_opted_out',
  'crm_suggestion',
  'crm_no_answer',
] as const;
export type ValueFact = (typeof VALUE_FACTS)[number];

/** Every fact belongs to one source. */
export const FACT_SOURCE: Record<ValueFact, ValueSource> = {
  brief_company_found: 'brief',
  brief_no_company_found: 'brief',
  request_work_domain: 'request',
  request_free_mail: 'request',
  request_no_address: 'request',
  request_kind: 'request',
  request_route_escalate: 'request',
  request_route_context_first: 'request',
  request_route_deflect: 'request',
  request_seller: 'request',
  request_verified_sender: 'request',
  history_known_contact: 'history',
  history_contact_level: 'history',
  history_forwarded_before: 'history',
  history_message_taken_before: 'history',
  history_judge_high: 'history',
  history_judge_low: 'history',
  history_booked_before: 'history',
  history_opted_out: 'history',
  crm_suggestion: 'crm',
  crm_no_answer: 'crm',
};

export const FACT_NOTES: Record<ValueFact, string> = {
  brief_company_found: 'The brief found a public company description.',
  brief_no_company_found: 'The brief found no public company description.',
  request_work_domain: 'The address is on a company domain.',
  request_free_mail: 'The address is on a free mail service.',
  request_no_address: 'No address was given.',
  request_kind: 'What the request is for.',
  request_route_escalate: 'Triage routed the thread to escalate or book.',
  request_route_context_first: 'Triage asked for context first.',
  request_route_deflect: 'Triage routed the thread to deflect.',
  request_seller: 'Triage marked the sender as selling to you.',
  request_verified_sender: 'The sender address is verified.',
  history_known_contact: 'The sender is a known contact.',
  history_contact_level: 'You gave this contact a level.',
  history_forwarded_before: 'An earlier call from this contact was forwarded to you.',
  history_message_taken_before: 'An earlier call from this contact ended in a message.',
  history_judge_high: 'Earlier calls from this contact scored 70 or more.',
  history_judge_low: 'Earlier calls from this contact scored under 40.',
  history_booked_before: 'This contact has booked with you before.',
  history_opted_out: 'This contact opted out of outreach before.',
  crm_suggestion: 'Your CRM suggested a rating; it moves the number by at most the cap.',
  crm_no_answer: 'CRM did not answer',
};

/**
 * The shipped weights: points added to the base of 50 for each fact. The operator's own weights come
 * with s21-value-policy; until then these are the only ones. No model ever gives a weight.
 */
export const DEFAULT_WEIGHTS: Record<ValueFact, number> = {
  brief_company_found: 10,
  brief_no_company_found: -5,
  request_work_domain: 5,
  request_free_mail: -5,
  request_no_address: -5,
  request_kind: 0,
  request_route_escalate: 10,
  request_route_context_first: 0,
  request_route_deflect: -10,
  request_seller: -15,
  request_verified_sender: 5,
  history_known_contact: 10,
  history_contact_level: 10,
  history_forwarded_before: 5,
  history_message_taken_before: 0,
  history_judge_high: 5,
  history_judge_low: -5,
  history_booked_before: 5,
  history_opted_out: -10,
  // A CRM's points are its rating minus the base, held to this many either way (the cap, D117 point 1:
  // the operator changes it with the other points). A CRM that did not answer is always worth 0.
  crm_suggestion: 20,
  crm_no_answer: 0,
};

/**
 * The most a CRM's rating moves the number, either way (s21-crm-gigradar, D117). It is the shipped points of
 * `crm_suggestion`: like every point, it is the operator's to change (D117 point 1); the operator's number
 * reaches the rating as `ValueDeps.crmCap`. Its points are its rating minus the base of 50, held to this
 * cap, never above 50.
 */
export const CRM_CAP_DEFAULT = DEFAULT_WEIGHTS.crm_suggestion;
export const CRM_CAP_MAX = 50;

/** Fixed lines for what a CRM's suggestion asked for and was refused; never text from the CRM. */
export const CRM_REFUSALS = {
  inside_role: 'The CRM named an inside role for an outside item; refused.',
  unknown_role: 'The CRM named a role that is not set up here; refused.',
  no_role_check: 'The CRM named a role that could not be checked; refused.',
  assistant_not_allowed: "The CRM named an assistant outside the role's list; refused.",
  assistant_without_role: 'The CRM named an assistant without a role to check it against; refused.',
  lift_hold: 'The CRM suggested an outcome that would lift the decline hold; refused.',
} as const;
export type CrmRefusal = keyof typeof CRM_REFUSALS;

/** Points for each request kind; `unknown` is always 0. */
export const KIND_WEIGHTS: Record<RequestKind, number> = {
  buy: 20,
  hire: 15,
  partner: 10,
  advice: 5,
  other: 0,
  pitch_to_us: -20,
  unknown: 0,
};

export const VALUE_BASE = 50;

/** The bands the number falls in (plan decision 4): who would take it. A low number alone never declines. */
export const VALUE_BANDS = ['operator', 'together', 'assistant'] as const;
export type ValueBand = (typeof VALUE_BANDS)[number];
export const BAND_OPERATOR_FROM = 70;
export const BAND_TOGETHER_FROM = 45;

/** The only outcome this story sets: a suspected scam is held for a decline, whatever the number. */
export const VALUE_HOLDS = ['decline_hold'] as const;
export type ValueHold = (typeof VALUE_HOLDS)[number];

/** The red flags, fixed lines from code. */
export const VALUE_RED_FLAGS = ['self_steering', 'scam_suspect'] as const;
export type ValueRedFlag = (typeof VALUE_RED_FLAGS)[number];
export const RED_FLAG_NOTES: Record<ValueRedFlag, string> = {
  self_steering: 'The message tries to set its own rating, role or handling; it was ignored and gives no points.',
  scam_suspect: 'The scam screen suspects this sender; it is held for a decline whatever the number.',
};

/** One reason: a fact, its source, its points, and where it was found (untrusted when it came from outside). */
export interface ValueReason {
  fact: ValueFact;
  source: ValueSource;
  points: number;
  note: string;
  /** The request kind, for `request_kind` only. */
  kind?: RequestKind;
  /** The contact level, for `history_contact_level` only (operator-set text). */
  level?: string;
  /** Where the fact was found: a booking or thread id, a public page, a count of calls. */
  ref: string;
  /** What the CRM suggested, for `crm_suggestion` only. */
  crm?: CrmDetail;
}

/**
 * A CRM's suggestion as Cardea kept it. The rating, outcome, role and assistant are checked values; the
 * refusals are fixed lines; `notes` and `refs` are the CRM's own words, untrusted data that never move the
 * number or the outcome.
 */
export interface CrmDetail {
  rating: number;
  outcome: 'operator' | 'together' | 'assistant' | 'decline_hold' | null;
  /** True only when the outcome agrees with the thresholds (or the hold) of the final number. */
  outcomeCounts: boolean;
  /** The role it named, kept only when that role is an outside role here. */
  role: string | null;
  /** The assistant it named, kept only when the kept role allows it. */
  assistant: string | null;
  refused: CrmRefusal[];
  notes: string[];
  refs: string[];
}

/** A guest's own claim (budget, size): shown as a claim, worth 0 points (plan decision 1). */
export interface ValueClaim {
  source: ValueSource;
  /** The words as the guest wrote them: untrusted. */
  text: string;
}

export interface ValueRating {
  item: ValueItemRef;
  version: number;
  score: number;
  band: ValueBand;
  thin: boolean;
  hold: ValueHold | null;
  kind: RequestKind;
  reasons: ValueReason[];
  claims: ValueClaim[];
  redFlags: ValueRedFlag[];
  sources: ValueSource[];
  ratedAt: string;
}
