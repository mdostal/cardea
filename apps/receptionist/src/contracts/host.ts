import type { Secret } from '@cardea/conversation';

export interface Offer {
  provider: string;
  plan: string;
  region: string;
  monthlyUsd: string;
}
/**
 * What an operation hands the provider: one token, or a set of named keys a provider signs requests with
 * (OVH US: application key, application secret and consumer key). Typed at the terminal, never saved.
 */
export type HostCredential = Secret | Readonly<Record<string, Secret>>;

export interface HostAdapter {
  /**
   * Checks the credential can do `need` before anything is ordered or changed (and, to rent, that the account
   * can pay). Throws `KeyProblem` naming what to redo.
   */
  check?(need: 'rent' | 'inspect' | 'release', token: HostCredential): Promise<void>;
  /** Every offer; the token only when the provider shows prices to an account. */
  list?(token?: Secret): Promise<Offer[]>;
  quote(region: string, token?: Secret, plan?: string): Promise<Offer>;
  /**
   * `label` names this one order at the provider (server, instance or data center name), so an order whose
   * response was lost can be found there. Throws `OrderNotPlaced` when it stopped before asking to buy.
   */
  rent(
    offer: Offer & { sshKey?: string; label?: string },
    token: HostCredential,
  ): Promise<{ order: number; service?: string }>;
  inspect(service: string, token: HostCredential): Promise<{ service: string; state: string }>;
  release(service: string, token: HostCredential, confirmation?: Secret): Promise<'requested' | 'confirmed'>;
}

/** A rental that stopped before the provider was asked to buy: nothing was ordered (PANT-3323). */
export class OrderNotPlaced extends Error {}

/**
 * The credential cannot do the operation, or the account cannot pay: nothing was ordered or changed. Its message is
 * Cardea's own text naming the step to redo, never a provider response, so it may be shown to the person.
 */
export class KeyProblem extends OrderNotPlaced {}
