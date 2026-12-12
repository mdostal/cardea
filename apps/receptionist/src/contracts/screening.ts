// Screening contracts (s1-contracts, D19, D21, D35): fixed rules, operator
// segments, questions and the code gate on the model's proposed action.
import type { ActionGate, TrustedRules } from '@cardea/conversation';

/**
 * One receptionist's screening setup, from operator settings only. Forward
 * targets here are ids and labels; their numbers stay in core.
 */
export interface ScreeningConfig {
  receptionistName: string;
  operatorSegments: readonly string[];
  fitCriteria: readonly string[];
  questions: readonly { id: string; ask: string; required: boolean }[];
  forwardTargets: readonly { id: string; label: string }[];
  greeting: string;
  closingLines: { forwarded: string; messageTaken: string; limit: string };
}

/** The screening behaviour the host plugs into the engine. */
export interface ScreeningPolicy {
  /** Built only through a `RulesProvider`, from shipped code and operator settings. */
  rules(): TrustedRules;
  /** Forward only when every required question is answered and the target id is configured; otherwise take_message. */
  gate: ActionGate;
  openingLine(mode: 'screen' | 'message_only'): string;
}
