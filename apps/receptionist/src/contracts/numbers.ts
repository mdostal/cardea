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

/** A carrier's numbers API behind Cardea's own port. */
export interface NumbersAdapter {
  connect(): Promise<{ accountLabel: string; trial: boolean }>;
  search(q: { country: string; areaCode?: string; contains?: string; limit: number }): Promise<NumberOffer[]>;
  buy(offerId: string): Promise<OwnedNumber>;
  list(): Promise<OwnedNumber[]>;
  bind(numberId: string, b: { voiceUrl: string; statusUrl?: string }): Promise<void>;
}
