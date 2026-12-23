import type { AdapterDescriptor, Secret } from '@cardea/conversation';
import { z } from 'zod';
import { type HostAdapter, OrderNotPlaced } from '../../contracts/host.js';

export const OVH = 'host.ovh-us';
export const regions = ['US-EAST-VA', 'US-WEST-OR'] as const;
export const serviceName = z.string().regex(/^vps-[a-z0-9-]+\.vps\.ovh\.(us|net)$/);
const planCode = 'vps-2027-model2';
const api = 'https://api.us.ovhcloud.com/1.0';
const id = z.number().int().positive();
const catalog = z.object({
  locale: z.object({ currencyCode: z.literal('USD'), subsidiary: z.literal('US') }),
  plans: z.array(z.object({ planCode: z.string() }).passthrough()),
});
const plan = z.object({
  configurations: z.array(z.object({ name: z.string(), values: z.array(z.string()) })),
  pricings: z.array(
    z.object({
      interval: z.number(),
      intervalUnit: z.string(),
      mode: z.string(),
      price: z.number().int(),
      commitment: z.number(),
      capacities: z.array(z.string()),
    }),
  ),
});

export function ovhUs(send: typeof fetch = fetch): HostAdapter {
  async function request(path: string, token?: Secret, body?: object): Promise<unknown> {
    const response = await send(api + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token.reveal()}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error(`OVH US request failed (HTTP ${response.status}).`);
    return response.status === 204 ? null : response.json();
  }
  async function quote(region: string) {
    z.enum(regions).parse(region);
    const data = catalog.parse(await request('/order/catalog/public/vps?ovhSubsidiary=US'));
    const product = plan.parse(data.plans.find((p) => p.planCode === planCode));
    const rate = product.pricings.find(
      (p) =>
        p.mode === 'default' &&
        p.interval === 1 &&
        p.intervalUnit === 'month' &&
        p.commitment === 0 &&
        p.capacities.includes('renew'),
    );
    if (
      !rate ||
      rate.price <= 0 ||
      rate.price % 1000000 !== 0 ||
      !product.configurations.some((c) => c.name === 'vps_datacenter' && c.values.includes(region))
    )
      throw new Error('OVH US has no matching monthly VPS-2 offer.');
    // Catalog amounts are hundred-millionths of a currency unit.
    return { provider: OVH, plan: 'VPS-2', region, monthlyUsd: (rate.price / 100000000).toFixed(2) };
  }
  async function delivered(order: number, token: Secret) {
    const deadline = Date.now() + 150000;
    const path = `/me/order/${order}/details`;
    for (let attempt = 0; attempt < 30 && Date.now() < deadline; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 5000));
      const details = z
        .array(id)
        .max(32)
        .parse(await request(path, token));
      for (const detail of details) {
        if (Date.now() >= deadline) return undefined;
        const { domain } = z.object({ domain: z.string().nullable() }).parse(await request(`${path}/${detail}`, token));
        if (domain && serviceName.safeParse(domain).success) return domain;
      }
    }
    return undefined;
  }
  return {
    quote,
    async rent(offer, token) {
      const current = await quote(offer.region);
      if (offer.provider !== OVH || offer.plan !== current.plan || offer.monthlyUsd !== current.monthlyUsd)
        throw new OrderNotPlaced('Offer changed. Request a new quote.');
      const { cartId } = z
        .object({ cartId: z.string().regex(/^[a-zA-Z0-9-]+$/) })
        .parse(await request('/order/cart', token, { ovhSubsidiary: 'US' }));
      const cart = `/order/cart/${cartId}`;
      await request(`${cart}/assign`, token, {});
      const { itemId } = z
        .object({ itemId: id })
        .parse(await request(`${cart}/vps`, token, { duration: 'P1M', planCode, pricingMode: 'default', quantity: 1 }));
      for (const [label, value] of [
        ['vps_datacenter', offer.region],
        ['vps_os', 'Debian 13'],
      ]) {
        await request(`${cart}/item/${itemId}/configuration`, token, { label, value });
      }
      const checkout = `${cart}/checkout`;
      const preview = z
        .object({ prices: z.object({ withTax: z.object({ currencyCode: z.literal('USD'), value: z.number() }) }) })
        .parse(await request(checkout, token));
      if (preview.prices.withTax.value !== Number(offer.monthlyUsd))
        throw new OrderNotPlaced('Checkout total differs from the approved amount.');
      const { orderId: order } = z
        .object({ orderId: id })
        .parse(await request(checkout, token, { autoPayWithPreferredPaymentMethod: true }));
      // A paid order remains successful even if provisioning or subsequent inspection fails.
      const service = await delivered(order, token).catch(() => undefined);
      return service ? { order, service } : { order };
    },
    async inspect(service, token) {
      const { state } = z
        .object({ state: z.string().regex(/^[a-zA-Z_-]+$/) })
        .parse(await request(`/vps/${serviceName.parse(service)}`, token));
      return { service, state };
    },
    async release(service, token, confirmation) {
      const path = `/vps/${serviceName.parse(service)}`;
      if (confirmation?.reveal()) {
        await request(`${path}/confirmTermination`, token, { token: confirmation.reveal() });
        return 'confirmed';
      }
      await request(`${path}/terminate`, token, {});
      return 'requested';
    },
  };
}

export const ovhDescriptor: AdapterDescriptor<'host'> = {
  descriptorVersion: 1,
  id: OVH,
  capability: 'host',
  title: 'OVH (United States)',
  summary: 'Rent and manage a VPS in the United States after terminal approval.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: z.strictObject({}),
  secrets: [],
  wizardSteps: [
    {
      id: 'ovh-us',
      title: 'OVH US',
      help: 'Enter the OVH US access token at the terminal when approving the order.',
      fields: [],
    },
  ],
  async doctor() {
    return [{ level: 'ok', message: 'OVH US uses a terminal token per operation. No saved credentials.' }];
  },
  async create() {
    return ovhUs();
  },
};
