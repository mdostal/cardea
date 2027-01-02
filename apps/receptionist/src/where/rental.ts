import type { Offer } from '../contracts/host.js';

/** The key as a person can recognise it: its last characters and its comment, never the whole line. */
function keyShown(line: string | undefined): string {
  const [, body = '', ...comment] = (line ?? '').trim().split(' ');
  if (body === '') return 'the Ed25519 public key you give';
  return `the Ed25519 public key you gave (ending ${body.slice(-8)}${comment.length > 0 ? `, ${comment.join(' ')}` : ''})`;
}

export function rentSummary(
  input: Offer & { slug: string; sshKey?: string; address?: string; publicKey?: string },
): string {
  if (input.provider === 'host.hetzner')
    return `Rent Hetzner ${input.plan} in ${input.region} for USD ${input.monthlyUsd}/month including IPv4 for ${input.slug}, Debian 12 with SSH key ID ${input.sshKey}. Installation is manual.`;
  if (input.provider === 'host.ionos')
    return `Rent IONOS Cloud ${input.plan} in ${input.region} for about USD ${input.monthlyUsd}/month (billed by the hour) for ${input.slug}, Debian with ${keyShown(input.publicKey)} in its own data center. Installation is manual.`;
  if (input.provider === 'host.vultr')
    return `Rent Vultr ${input.plan} in ${input.region} for at most USD ${input.monthlyUsd}/month (billed by the hour) for ${input.slug}, Debian with ${keyShown(input.publicKey)} for root. Installation is manual.`;
  if (input.provider === 'host.digitalocean')
    return `Rent DigitalOcean ${input.plan} in ${input.region} for at most USD ${input.monthlyUsd}/month (billed by the hour) for ${input.slug}, Debian with ${keyShown(input.publicKey)} for root. Installation is manual.`;
  return [
    `Rent OVH US ${input.plan} in ${input.region}, month to month, on the preferred payment method.`,
    ovhPrice(input),
    `Then install the server as scripts/install-server does (a web server with a certificate for ${input.address ?? 'the web name you give'}, a firewall, signed updates, start at boot) and copy ${input.slug} there over SSH without secrets.`,
  ].join(' ');
}

/** The price before tax, the tax when OVH tells it, and the total the order may reach (PANT-3688). */
function ovhPrice({ monthlyUsd, taxUsd, totalUsd }: Offer): string {
  const total = totalUsd ?? monthlyUsd;
  if (taxUsd !== undefined)
    return `USD ${monthlyUsd} a month before tax, USD ${taxUsd} tax as OVH tells it: USD ${total} a month in all. At a higher total nothing is bought.`;
  return `USD ${monthlyUsd} a month before tax. OVH tells the tax only at checkout: the order goes through at USD ${total} a month in all or less, and at a higher total nothing is bought.`;
}
