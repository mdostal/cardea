import type { Secret } from '@cardea/conversation';

export interface Offer {
  provider: string;
  plan: string;
  region: string;
  monthlyUsd: string;
}
export interface HostAdapter {
  /**
   * Checks the token can do `need` before anything is ordered or changed (and, to rent, that the account can pay).
   * Throws `KeyProblem` naming the step to redo. Called before an approval is used up, so it can be retried.
   */
  check?(need: 'rent' | 'inspect' | 'release', token: Secret): Promise<void>;
  /** Every offer; the token only when the provider shows prices to an account. */
  list?(token?: Secret): Promise<Offer[]>;
  quote(region: string, token?: Secret, plan?: string): Promise<Offer>;
  /**
   * `label` names this one order at the provider (server, instance or data center name), so an order whose
   * response was lost can be found there. Throws `OrderNotPlaced` when it stopped before asking to buy.
   */
  rent(offer: Offer & { sshKey?: string; label?: string }, token: Secret): Promise<{ order: number; service?: string }>;
  inspect(service: string, token: Secret): Promise<{ service: string; state: string }>;
  release(service: string, token: Secret, confirmation?: Secret): Promise<'requested' | 'confirmed'>;
}

/** A rental that stopped before the provider was asked to buy: nothing was ordered (PANT-3323). */
export class OrderNotPlaced extends Error {
  /** `tell` is Cardea's own sentence for the operator: what to redo. Never a provider's words. */
  constructor(
    message: string,
    readonly tell?: string,
  ) {
    super(message);
  }
}

/**
 * The keys cannot do the operation, or the account cannot pay: nothing was ordered or changed (PANT-3392).
 * `tell` names the step to redo, in Cardea's own words.
 */
export class KeyProblem extends OrderNotPlaced {
  declare readonly tell: string;
  constructor(message: string, tell: string) {
    super(message, tell);
  }
}
