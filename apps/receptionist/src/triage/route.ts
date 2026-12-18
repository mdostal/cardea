// The four-way router (PANT-2942, S13.7, G12, G28). Code decides the route from the signals and the
// sender's verification; a model's classification only ever adds caution signals before this runs.
//
//   1. any scam signal (impersonation, fraud_domain, harvesting), unless the operator released the
//      thread                                                               -> quarantine_scam
//   2. a seller or an agency                                                -> rolodex_or_deflect
//   3. any context signal, a held lookup, or a sender who is not verified   -> request_context_first
//   4. a verified sender (DMARC pass + stored contact) with none of the above -> escalate_or_book
import { DEFLECT_SIGNALS, type FoundSignal, SCAM_SIGNALS, type TriageRoute } from './types.js';

export interface RouteFacts {
  signals: readonly FoundSignal[];
  verified: boolean;
  held: boolean;
  /** The operator released this thread from quarantine: scam signals no longer quarantine it. */
  released: boolean;
}

const has = (signals: readonly FoundSignal[], set: readonly string[]) => signals.some((s) => set.includes(s.signal));

export function decideRoute(facts: RouteFacts): TriageRoute {
  if (!facts.released && has(facts.signals, SCAM_SIGNALS)) return 'quarantine_scam';
  if (has(facts.signals, DEFLECT_SIGNALS)) return 'rolodex_or_deflect';
  // G12: an unverified sender never reaches escalate_or_book.
  if (facts.signals.length > 0 || facts.held || !facts.verified) return 'request_context_first';
  return 'escalate_or_book';
}
