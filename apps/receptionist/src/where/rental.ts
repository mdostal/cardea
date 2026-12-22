import type { Offer } from '../contracts/host.js';

export function rentSummary(input: Offer & { slug: string }): string {
  return `Rent OVH US ${input.plan} in ${input.region} for USD ${input.monthlyUsd}/month on the preferred payment method, install your Ed25519 public key and Podman, enable boot and copy ${input.slug} over SSH without secrets.`;
}
