// Screening contracts (s1-contracts, D19, D21, D35): fixed rules, operator
// segments, questions and the code gate on the model's proposed action.
import type { ActionGate, TrustedRules } from '@cardea/conversation';

/** Optional personality and role profile for a receptionist (operator settings only). */
export interface ReceptionistPersona {
  /** Role scope (e.g. front-desk/screening, technical sales/demo, scheduling/triage). */
  role?: string;
  /** Speaking tone and style (e.g. warm and concise, direct and technical). */
  tone?: string;
  /** Short persona bio describing who this receptionist represents and how they help. */
  bio?: string;
}

/** Seller-handling configuration derived from operator settings (`sellers.*`, D62). */
export interface SellersConfig {
  /** Editable list of pitch signs. */
  signs: readonly string[];
  /** Operator's own standing offer to sellers, at most 600 characters; absent means decline politely. */
  standingOffer?: string;
  /** Maximum replies kept in a pitch conversation before closing politely (default 6). */
  keepLimit: number;
}

/**
 * One receptionist's screening setup, from operator settings only. Forward
 * targets here are ids and labels; their numbers stay in core.
 */
export interface ScreeningConfig {
  receptionistName: string;
  persona?: ReceptionistPersona;
  operatorSegments: readonly string[];
  fitCriteria: readonly string[];
  questions: readonly { id: string; ask: string; required: boolean }[];
  forwardTargets: readonly { id: string; label: string }[];
  greeting: string;
  closingLines: { forwarded: string; messageTaken: string; limit: string };
  sellers?: SellersConfig;
}

/** The screening behaviour the host plugs into the engine. */
export interface ScreeningPolicy {
  /** Built only through a `RulesProvider`, from shipped code and operator settings. */
  rules(): TrustedRules;
  /** Forward only when every required question is answered and the target id is configured; otherwise take_message. */
  gate: ActionGate;
  openingLine(mode: 'screen' | 'message_only'): string;
}
