// The desk's cautious screener (S13.18, PANT-3241, D103): what a `cautious-screener` receptionist may do
// with an arrival the desk suspects, and how its three endings read.
//
//   ask       one neutral question about the claim, drafted from fixed text (no model, no links, no promise).
//             It waits for the operator to copy and send it: the channel is manual (D88).
//   clarify   one reply from the sender is recorded; a second, a refusal or no reply in time escalates to the
//             operator as unsure. A plausible reply or a model's opinion never clears anyone.
//   resolve   only the operator's own independent check ends the screening: a confirmed scam is quarantined
//             and reported, a missing or conflicting proof is held as unsure, an independent confirmation
//             hands the item once to the approved follow-up receptionist with a private note and a separate
//             thank-you draft for the sender.
//
// The allowlist below is the whole of what the screener can do; anything else (send, book, dial, fetch,
// read knowledge, promote to a protected inbox) is refused in code, whatever a rule, a sender or a model asks.

/** Everything the screener may do. */
export const SCREENER_ACTIONS = ['ask_question', 'record_clarification', 'hold_for_operator'] as const;
export type ScreenerAction = (typeof SCREENER_ACTIONS)[number];

/** The receptionist type that screens suspected arrivals. */
export const SCREENER_TYPE = 'cautious-screener';

/** How long a drafted question waits for the sender before the item goes to the operator as unsure. */
export const DESK_SCREEN_TIMEOUT_MS = 3 * 24 * 60 * 60 * 1000;

/** Clarifications from the sender the screener records before it escalates. */
export const DESK_SCREEN_CLARIFICATIONS = 1;

/** Something the screener may not do. */
export class ScreenerForbidden extends Error {
  constructor(readonly action: string) {
    super(`The screener may not ${action}.`);
    this.name = 'ScreenerForbidden';
  }
}

/** Refuses any action outside the allowlist. */
export function screenerMay(action: string): asserts action is ScreenerAction {
  if (!(SCREENER_ACTIONS as readonly string[]).includes(action)) throw new ScreenerForbidden(action);
}

/** The one neutral question: hesitant, about the claim, with no link, payment, promise or private detail. */
export const SCREENER_QUESTION =
  'Thank you for your message. Before we go further, could you tell us which organisation you are writing on behalf of?';

/** The thank-you the sender gets after a confirmed hand-off; a draft like every other reply. */
export const SCREENER_SENDER_NOTICE = 'Thank you for your patience. We verified your request and passed it along.';

/**
 * How the operator checked, independently of the item. A number, address or link the sender gave is never a
 * check: verification uses a published directory or a contact already on file.
 */
export const DESK_INDEPENDENT_CHECKS = ['published_directory', 'contact_on_file', 'in_person'] as const;
export type DeskIndependentCheck = (typeof DESK_INDEPENDENT_CHECKS)[number];

/** Why a screening stays unsure. */
export const DESK_UNSURE_REASONS = [
  'proof_missing',
  'proof_conflicting',
  'refused',
  'ambiguous',
  'timeout',
  'observe_only',
] as const;
export type DeskUnsureReason = (typeof DESK_UNSURE_REASONS)[number];

/** What the operator found. */
export const DESK_SCREEN_FINDINGS = ['confirmed', 'impersonation', 'unconfirmed'] as const;
export type DeskScreenFinding = (typeof DESK_SCREEN_FINDINGS)[number];

const CONFIRMED_BY: Record<DeskIndependentCheck, string> = {
  published_directory: 'The published switchboard confirmed the request.',
  contact_on_file: 'A contact already on file confirmed the request.',
  in_person: 'The request was confirmed in person.',
};

const UNSURE_BECAUSE: Record<DeskUnsureReason, string> = {
  proof_missing: 'No independent confirmation was found yet.',
  proof_conflicting: 'The independent check did not match the claim.',
  refused: 'The sender would not say who they write for.',
  ambiguous: 'The sender wrote again without settling the claim.',
  timeout: 'The sender did not answer the question in time.',
  observe_only: 'The screener only observes, so it asked nothing.',
};

/** The private note for a vetted hand-off: fixed text from the check code, never from the item. */
export const vettedNote = (check: DeskIndependentCheck) => `Initially suspected impersonation. ${CONFIRMED_BY[check]}`;

/** The private note for an unsure item: the check that is missing, for the operator only. */
export const unsureNote = (reason: DeskUnsureReason) => `Suspected impersonation. ${UNSURE_BECAUSE[reason]}`;

/** The private note for a confirmed scam. */
export const SCAM_NOTE = 'Impersonation confirmed by an independent check. Contact ended and reported.';
