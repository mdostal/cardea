import { type AdapterDescriptor, Secret } from '@cardea/conversation';
import { z } from 'zod';
import { type HostAdapter, type HostCredential, KeyProblem, OrderNotPlaced } from '../../contracts/host.js';
import { missingRights, type OvhKeys, type OvhNeed, ovhSignature, ovhWalkthrough, redo } from './ovh-keys.js';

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
const credentialInfo = z.object({
  status: z.string(),
  rules: z.array(z.object({ method: z.string(), path: z.string() })).max(500),
});

/** An OVH answer that was not a success; only its status is kept, never its body. */
class Refused extends Error {
  constructor(readonly status: number) {
    super(`OVH US request failed (HTTP ${status}).`);
  }
}

/** One OAuth token, or the three keys from OVH's key page; an application key alone is taken as an OAuth token. */
export function ovhCredential(credential: HostCredential): Secret | OvhKeys {
  if (credential instanceof Secret) return credential;
  const value = (name: string) => {
    const secret = credential[name];
    return secret?.reveal().trim() ? secret : undefined;
  };
  const [applicationKey, applicationSecret, consumerKey] = [
    value('applicationKey'),
    value('applicationSecret'),
    value('consumerKey'),
  ];
  if (applicationKey && applicationSecret && consumerKey) return { applicationKey, applicationSecret, consumerKey };
  const token = value('token') ?? (applicationSecret || consumerKey ? undefined : applicationKey);
  if (token) return token;
  throw new KeyProblem(redo.partial);
}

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

export function ovhUs(send: typeof fetch = fetch, now: () => number = Date.now): HostAdapter {
  // OVH's clock minus this machine's, in seconds: signed requests carry OVH's server time (GET /auth/time).
  let skew: number | undefined;
  async function serverTime(): Promise<number> {
    if (skew === undefined) {
      const time = z
        .number()
        .int()
        .positive()
        .parse(await request('/auth/time'));
      skew = time - Math.floor(now() / 1000);
    }
    return Math.floor(now() / 1000) + skew;
  }
  async function headers(
    method: string,
    url: string,
    body: string,
    credential?: HostCredential,
  ): Promise<Record<string, string>> {
    if (!credential) return {};
    const keys = ovhCredential(credential);
    if (keys instanceof Secret) return { Authorization: `Bearer ${keys.reveal()}` };
    const timestamp = await serverTime();
    const consumer = keys.consumerKey.reveal();
    return {
      'X-Ovh-Application': keys.applicationKey.reveal(),
      'X-Ovh-Consumer': consumer,
      'X-Ovh-Timestamp': String(timestamp),
      'X-Ovh-Signature': ovhSignature(keys.applicationSecret.reveal(), consumer, method, url, body, timestamp),
    };
  }
  async function request(path: string, token?: HostCredential, body?: object): Promise<unknown> {
    const method = body ? 'POST' : 'GET';
    const url = api + path;
    const text = body ? JSON.stringify(body) : '';
    const response = await send(url, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json', ...(await headers(method, url, text, token)) },
      ...(body ? { body: text } : {}),
    });
    if (!response.ok) throw new Refused(response.status);
    return response.status === 204 ? null : response.json();
  }
  // Wrong, expired or under-permitted keys and an account that cannot pay are found before anything is ordered.
  async function check(need: OvhNeed, credential: HostCredential): Promise<void> {
    const keys = ovhCredential(credential);
    const refused = (error: unknown, problem: string) => {
      if (error instanceof Refused && [400, 401, 403].includes(error.status)) throw new KeyProblem(problem);
      throw error;
    };
    if (keys instanceof Secret) {
      // An OAuth token's rights cannot be read; one call shows whether OVH takes it at all.
      await request('/me', credential).catch((error) => refused(error, redo.keys));
    } else {
      const info = credentialInfo.parse(
        await request('/auth/currentCredential', credential).catch((error) => refused(error, redo.keys)),
      );
      if (info.status !== 'validated') throw new KeyProblem(redo.expired);
      const missing = missingRights(info.rules, need);
      if (missing.length > 0) throw new KeyProblem(redo.rights(missing));
    }
    if (need !== 'rent') return;
    const methods = z
      .array(z.number())
      .parse(
        await request('/me/payment/method?status=VALID', credential).catch((error) =>
          refused(error, redo.rights(['GET /me/payment/method'])),
        ),
      );
    if (methods.length === 0) throw new KeyProblem(redo.payment);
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
  async function delivered(order: number, token: HostCredential) {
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
    check,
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
      help: ovhWalkthrough(),
      fields: [],
    },
  ],
  async doctor() {
    return [{ level: 'ok', message: 'OVH US uses keys from OVH’s key page per operation. No saved credentials.' }];
  },
  async create() {
    return ovhUs();
  },
};
