// Numbers contracts (s1-contracts, D45): the wizard connects the carrier
// account, searches, buys or picks a number and binds its voice webhook.
// Phone numbers here are operator data; none of them reaches the model.

/** A number on offer. `monthlyPrice.amount` is a decimal string, as the carrier gives it. */
export interface NumberOffer {
  offerId: string;
  e164: string;
  locality?: string;
  monthlyPrice?: { amount: string; currency: string };
  capabilities: { voice: boolean };
}

/** A number the account owns; `boundTo` is the voice URL it is bound to, when bound. */
export interface OwnedNumber {
  numberId: string;
  e164: string;
  boundTo?: string;
}

/** The typed confirmation a purchase needs: the operator types the offer's number back. */
export interface PurchaseConfirmation {
  e164: string;
}

/** The most offers one search returns, whatever `limit` asks for. */
export const NUMBERS_SEARCH_CAP = 10;

/**
 * A carrier's numbers API behind Cardea's own port.
 *
 * - `search` returns at most `min(limit, NUMBERS_SEARCH_CAP)` offers, all with voice; `monthlyPrice`
 *   is present only when the carrier reported one.
 * - `buy` spends money: it throws a `NumbersError` of kind `confirmation`, and calls the carrier not at
 *   all, unless `confirm.e164` equals the offer's number exactly (s1-numbers-twilio, D41 spirit).
 * - `bind` points the number's voice webhook (POST) and optional status callback at Cardea; binding
 *   the same URLs again changes nothing.
 */
export interface NumbersAdapter {
  readonly channelId?: string;
  connect(): Promise<{ accountLabel: string; trial: boolean }>;
  search(q: { country: string; areaCode?: string; contains?: string; limit: number }): Promise<NumberOffer[]>;
  buy(offerId: string, confirm: PurchaseConfirmation): Promise<OwnedNumber>;
  list(): Promise<OwnedNumber[]>;
  bind(numberId: string, b: { voiceUrl: string; statusUrl?: string }): Promise<void>;
  /**
   * Places a forwarding test call from an owned number to `to`; the answered leg fetches `answerUrl`
   * (s11-one-phone). Carriers without it leave it out and the test reports why.
   */
  placeTestCall?(from: string, to: string, answerUrl: string): Promise<void>;
}

/**
 * Why a numbers call failed. The first four come from the carrier; `confirmation` and `invalid` are
 * refusals before any carrier call.
 */
export type NumbersErrorKind = 'auth' | 'not_found' | 'quota' | 'unavailable' | 'confirmation' | 'invalid';

/**
 * A named numbers failure. Its message is written by Cardea, never copied from the carrier, and
 * carries no credential; it keeps no `cause`, so the carrier's raw error cannot reach a log.
 */
export class NumbersError extends Error {
  override readonly name = 'NumbersError';
  readonly kind: NumbersErrorKind;
  /** The carrier's own error code, when it gave one (a number, never a credential). */
  readonly carrierCode?: number;

  constructor(kind: NumbersErrorKind, message: string, carrierCode?: number) {
    super(message);
    this.kind = kind;
    if (carrierCode !== undefined) this.carrierCode = carrierCode;
  }
}
