// Numbers contracts (s1-contracts, D45): the wizard connects the carrier
// account, searches, buys or picks a number and binds its voice webhook.
// Phone numbers here are operator data; none of them reaches the model.

import type { NumberCheck } from './channel.js';

/** An amount as the carrier gives it: `amount` is a decimal string. */
export interface NumberPrice {
  amount: string;
  currency: string;
}

/**
 * What the carrier demands before a number can be used: an address anywhere, in the number's country, in its
 * town or abroad, identity or business papers, or agreeing to terms.
 */
export type NumberNeed = 'address' | 'address_in_country' | 'address_in_town' | 'address_abroad' | 'papers' | 'terms';

/** A number on offer. What the carrier did not say is absent. */
export interface NumberOffer {
  offerId: string;
  e164: string;
  /** The town, as the carrier writes it. */
  locality?: string;
  /** The two-letter state or province, in the United States and Canada. */
  region?: string;
  monthlyPrice?: NumberPrice;
  /** What the carrier asks once, when the number is bought. */
  oneOffPrice?: NumberPrice;
  capabilities: { voice: boolean; sms?: boolean };
  needs?: NumberNeed;
}

/** The ways a carrier's search can be narrowed in one country. A page shows these and no others. */
export interface NumberFilters {
  areaCode: boolean;
  town: boolean;
  /** A two-letter state or province. */
  region: boolean;
  /** The carrier finds a town only together with its state. */
  townNeedsRegion: boolean;
  /** Digits anywhere in the number. */
  digits: boolean;
  tollFree: boolean;
}

export interface NumberQuery {
  /** Two-letter country code. */
  country: string;
  areaCode?: string;
  town?: string;
  region?: string;
  /** Digits anywhere in the number; with a leading `+`, the start of the whole number. */
  contains?: string;
  /** Only toll free numbers. Otherwise a search returns none of them. */
  tollFree?: boolean;
  limit: number;
  /** `next` of the page before, with the same query. */
  from?: string;
}

/** One page of offers. `next` is there when the carrier may have more, also when this page is empty. */
export interface NumberPage {
  offers: NumberOffer[];
  next?: string;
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
export const NUMBERS_SEARCH_CAP = 20;

/**
 * A carrier's numbers API behind Cardea's own port.
 *
 * - `filters` says how its search can be narrowed in a country, from the carrier's own API reference;
 *   `search` refuses any other narrowing with a `NumbersError` of kind `invalid`, before any call.
 * - `search` returns at most `min(limit, NUMBERS_SEARCH_CAP)` offers a page, all with voice; `monthlyPrice`
 *   is present only when the carrier reported one.
 * - `buy` spends money: it throws a `NumbersError` of kind `confirmation`, and calls the carrier not at
 *   all, unless `confirm.e164` equals the offer's number exactly (s1-numbers-twilio, D41 spirit).
 * - `bind` points the number's voice webhook (POST) and optional status callback at Cardea; binding
 *   the same URLs again changes nothing.
 */
/** One call as the phone company lists it (PANT-3654). `from` is the caller's number, kept out of every record. */
export interface CarrierCall {
  carrierCallId: string;
  from: string | undefined;
  /** ISO 8601. */
  startedAt: string;
  endedAt: string;
}

export interface NumbersAdapter {
  readonly channelId?: string;
  /** The carrier publishes no number prices; they are quoted on request (Bandwidth, PANT-3026). */
  readonly pricesOnRequest?: boolean;
  connect(): Promise<{ accountLabel: string; trial: boolean }>;
  filters(country: string): NumberFilters;
  search(q: NumberQuery): Promise<NumberPage>;
  buy(offerId: string, confirm: PurchaseConfirmation): Promise<OwnedNumber>;
  list(): Promise<OwnedNumber[]>;
  /**
   * Points the number's calls at `voiceUrl`. `fallbackUrl` is an https address of the operator's own that the phone
   * company uses when `voiceUrl` cannot be reached (PANT-3654): absent leaves the number's as it is, null clears it.
   * A carrier without `fallback` ignores it.
   */
  bind(numberId: string, b: { voiceUrl: string; statusUrl?: string; fallbackUrl?: string | null }): Promise<void>;
  /** True when `bind` gives the phone company `fallbackUrl` (PANT-3654). */
  readonly fallback?: true;
  /**
   * The incoming calls to the number that ended at `sinceMs` or later and were never answered, as the phone company
   * lists them (PANT-3654): a call Cardea could not be reached for is one. Absent when the carrier gives no list.
   */
  incomingSince?(numberId: string, sinceMs: number): Promise<CarrierCall[]>;
  /**
   * Turns the carrier's lookup of the registered caller name (CNAM, PANT-3641) on or off for one number. The carrier
   * bills every inbound call while it is on, whether or not a name is found, and looks up US numbers only. Absent
   * when the carrier offers no way to do it through its API.
   */
  nameLookup?(numberId: string, on: boolean): Promise<void>;
  /**
   * Whether that lookup is on for the number at the carrier now (PANT-4168): somebody may have changed it on the
   * carrier's own page. Undefined when the carrier does not say.
   */
  nameLookupNow?(numberId: string): Promise<boolean | undefined>;
  /**
   * What the phone network said of the caller's number, from the carrier's record of a finished call (PANT-4167);
   * undefined while there is no record yet. Absent when the carrier keeps none.
   */
  numberCheckOf?(carrierCallId: string): Promise<NumberCheck | undefined>;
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
