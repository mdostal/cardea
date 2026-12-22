import type { Offer } from '../contracts/host.js';

export function rentSummary(input: Offer & { slug: string; sshKey?: string }): string {
  if (input.provider === 'host.hetzner')
    return `Rent Hetzner ${input.plan} in ${input.region} for USD ${input.monthlyUsd}/month including IPv4 for ${input.slug}, Debian 12 with SSH key ID ${input.sshKey}. Installation is manual.`;
  return `Rent OVH US ${input.plan} in ${input.region} for USD ${input.monthlyUsd}/month on the preferred payment method, install your Ed25519 public key and Podman, enable boot and copy ${input.slug} over SSH without secrets.`;
}
