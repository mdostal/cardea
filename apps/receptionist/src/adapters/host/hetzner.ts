import { randomUUID } from 'node:crypto';
import type { AdapterDescriptor, Secret } from '@cardea/conversation';
import { z } from 'zod';
import { type HostAdapter, type Offer, OrderNotPlaced } from '../../contracts/host.js';
import { hetznerGuide } from '../provider-guides.js';

export const HETZNER = 'host.hetzner';
export const resourceId = z
  .string()
  .regex(/^[1-9]\d{0,15}$/)
  .refine((v) => Number.isSafeInteger(Number(v)));
export const code = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
const prices = z.array(
  z.object({ location: code, price_monthly: z.object({ gross: z.string().regex(/^\d{1,5}(\.\d{1,10})?$/) }) }),
);
const catalog = z.object({
  pricing: z.object({
    currency: z.literal('USD'),
    server_types: z.array(z.object({ name: code, prices })),
    primary_ips: z.array(z.object({ type: z.string(), prices })),
  }),
});
const id = z.number().int().positive();

export function hetzner(send: typeof fetch = fetch): HostAdapter & Required<Pick<HostAdapter, 'list'>> {
  async function request(token: Secret, path: string, method = 'GET', body?: object): Promise<unknown> {
    const response = await send(`https://api.hetzner.cloud/v1${path}`, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: { Authorization: `Bearer ${token.reveal()}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error('Hetzner request failed');
    return response.json();
  }
  async function list(token: Secret) {
    const { pricing } = catalog.parse(await request(token, '/pricing'));
    const ips = pricing.primary_ips.find((ip) => ip.type === 'ipv4');
    const offers: Offer[] = [];
    for (const type of pricing.server_types) {
      for (const price of type.prices) {
        const region = price.location;
        const ip = ips?.prices.find((p) => p.location === region);
        if (!ip) continue;
        const total = Number(price.price_monthly.gross) + Number(ip.price_monthly.gross);
        if (Number(price.price_monthly.gross) <= 0) continue;
        offers.push({
          provider: HETZNER,
          plan: type.name,
          region,
          monthlyUsd: (Math.round(total * 100 + 1e-8) / 100).toFixed(2),
        });
      }
    }
    return offers;
  }
  async function quote(region: string, token?: Secret, plan?: string) {
    if (!token) throw new Error('Terminal token required');
    const match = (await list(token)).find((p) => p.region === region && p.plan === plan);
    if (!match) throw new Error('No matching offer');
    return match;
  }
  return {
    list,
    quote,
    async rent(offer, token) {
      const key = Number(resourceId.parse(offer.sshKey));
      const current = await quote(offer.region, token, offer.plan);
      if (offer.provider !== HETZNER || current.monthlyUsd !== offer.monthlyUsd)
        throw new OrderNotPlaced('Offer changed');
      const { server } = z.object({ server: z.object({ id }) }).parse(
        await request(token, '/servers', 'POST', {
          name: offer.label ?? `cardea-${randomUUID()}`,
          server_type: offer.plan,
          location: offer.region,
          image: 'debian-12',
          ssh_keys: [key],
          public_net: { enable_ipv4: true, enable_ipv6: false },
        }),
      );
      return { order: server.id, service: String(server.id) };
    },
    async inspect(service, token) {
      const { server } = z
        .object({
          server: z.object({
            id,
            status: z.enum([
              'initializing',
              'starting',
              'running',
              'stopping',
              'off',
              'deleting',
              'rebuilding',
              'migrating',
              'unknown',
            ]),
          }),
        })
        .parse(await request(token, `/servers/${resourceId.parse(service)}`));
      if (String(server.id) !== service) throw new Error('Unexpected server');
      return { service, state: server.status };
    },
    async release(service, token) {
      const { action } = z
        .object({ action: z.object({ status: z.enum(['running', 'success']) }) })
        .parse(await request(token, `/servers/${resourceId.parse(service)}`, 'DELETE'));
      return action.status === 'success' ? 'confirmed' : 'requested';
    },
  };
}
export const hetznerDescriptor: AdapterDescriptor<'host'> = {
  descriptorVersion: 1,
  id: HETZNER,
  capability: 'host',
  title: 'Hetzner',
  summary: 'Rent and manage a cloud server after terminal approval.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: z.strictObject({}),
  secrets: [],
  guide: hetznerGuide,
  wizardSteps: [
    {
      id: 'hetzner',
      title: 'Hetzner',
      help: 'Enter the Hetzner access token at the terminal when approving the order.',
      fields: [],
    },
  ],
  async doctor() {
    return [{ level: 'ok', message: 'Hetzner uses a terminal token per operation. No saved credentials.' }];
  },
  async create() {
    return hetzner();
  },
};
