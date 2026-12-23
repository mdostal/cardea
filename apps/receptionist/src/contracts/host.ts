import type { Secret } from '@cardea/conversation';

export interface Offer {
  provider: string;
  plan: string;
  region: string;
  monthlyUsd: string;
}
export interface HostAdapter {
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
