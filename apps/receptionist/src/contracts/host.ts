import type { Secret } from '@cardea/conversation';

export interface Offer {
  provider: string;
  plan: string;
  region: string;
  monthlyUsd: string;
}
export interface HostAdapter {
  quote(region: string): Promise<Offer>;
  rent(offer: Offer, token: Secret): Promise<{ order: number; service?: string }>;
  inspect(service: string, token: Secret): Promise<{ service: string; state: string }>;
  release(service: string, token: Secret, confirmation?: Secret): Promise<'requested' | 'confirmed'>;
}
