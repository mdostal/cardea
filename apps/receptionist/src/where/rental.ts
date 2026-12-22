import type { Offer } from '../contracts/host.js';

export function rentSummary(input: Offer & { slug: string }): string {
  if (input.provider === 'host.ionos')
    return `Rent IONOS Cloud ${input.plan} in ${input.region} for about USD ${input.monthlyUsd}/month (billed by the hour) for ${input.slug}, Debian with your Ed25519 public key in its own data center. Installation is manual.`;
  if (input.provider === 'host.vultr')
    return `Rent Vultr ${input.plan} in ${input.region} for at most USD ${input.monthlyUsd}/month (billed by the hour) for ${input.slug}, Debian with your Ed25519 public key for root. Installation is manual.`;
  if (input.provider === 'host.digitalocean')
    return `Rent DigitalOcean ${input.plan} in ${input.region} for at most USD ${input.monthlyUsd}/month (billed by the hour) for ${input.slug}, Debian with your Ed25519 public key for root. Installation is manual.`;
  return `Rent OVH US ${input.plan} in ${input.region} for USD ${input.monthlyUsd}/month on the preferred payment method, install your Ed25519 public key and Podman, enable boot and copy ${input.slug} over SSH without secrets.`;
}
