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
  rent(offer: Offer & { sshKey?: string }, token: Secret): Promise<{ order: number; service?: string }>;
  inspect(service: string, token: Secret): Promise<{ service: string; state: string }>;
  release(service: string, token: Secret, confirmation?: Secret): Promise<'requested' | 'confirmed'>;
}
