import { createHash } from 'node:crypto';
import type { AdapterDescriptor, AdapterGuide, Secret } from '@cardea/conversation';
import { z } from 'zod';
import { type HostAdapter, KeyProblem, OrderNotPlaced, TotalAboveApproved } from '../../contracts/host.js';
import { signUpStep } from '../sign-up-links.js';

export const OVH = 'host.ovh-us';
export const regions = ['US-EAST-VA', 'US-WEST-OR'] as const;
export const serviceName = z.string().regex(/^vps-[a-z0-9-]+\.vps\.ovh\.(us|net)$/);
const planCode = 'vps-2027-model2';
const api = 'https://api.us.ovhcloud.com/1.0';
/** OVH's own page for making keys, with the rights Cardea needs filled in; it offers a validity of one day by itself. */
export const OVH_KEY_PAGE = `https://api.us.ovhcloud.com/createToken/?${[
  'GET=/auth/currentCredential',
  'GET=/me',
  'GET=/me/*',
  'GET=/order/cart/*',
  'POST=/order/cart',
  'POST=/order/cart/*',
  'GET=/vps/*',
  'POST=/vps/*',
].join('&')}`;

/**
 * What to do at OVH, in order (PANT-3358, PANT-3360); setup shows it where renting is chosen and again
 * where the keys are typed. The keys are typed at the terminal for one order and never saved, so there
 * is nothing to check ahead of it.
 */
export const ovhGuide: AdapterGuide = {
  provider: 'OVHcloud US',
  cost: 'An account is free. The server is billed monthly to your card; setup shows the plan and its monthly price before anything is ordered.',
  steps: [
    signUpStep('ovh', 'Make an OVHcloud US account, or sign in'),
    {
      text: 'Add a card or another payment method in the control panel, under Billing',
      url: 'https://us.ovhcloud.com/manager/',
    },
    {
      text: 'Open the key page, name the application Cardea, leave the validity at one day and make the keys',
      url: OVH_KEY_PAGE,
    },
    {
      text: 'The page shows three values once: application key, application secret and consumer key. Type them at the terminal when asked. Cardea uses them for this one step and does not save them.',
    },
  ],
  values: [
    { field: 'Application key', where: 'first line of the key page.', looksLike: 'A run of letters and digits.' },
    { field: 'Application secret', where: 'second line.', looksLike: 'A run of letters and digits.' },
    { field: 'Consumer key', where: 'third line.', looksLike: 'A run of letters and digits.' },
  ],
};

/** The three values of the key page as one credential. An OAuth access token has no colon in it. */
export const ovhKeys = (application: string, secret: string, consumer: string): string =>
  [application, secret, consumer].map((part) => part.trim()).join(':');

/** OVH's request signature: `$1$` and the SHA-1 of the secret, the consumer key and the request, joined by `+`. */
export function ovhSignature(
  secret: string,
  consumer: string,
  method: string,
  url: string,
  body: string,
  time: number,
): string {
  // SHA-1 is OVH's own request-signing scheme ("$1$" and the SHA-1 of the joined parts); the provider
  // accepts no other hash. It signs a request that travels over TLS and protects nothing at rest.
  return `$1$${createHash('sha1')
    .update([secret, consumer, method, url, body, String(time)].join('+'))
    .digest('hex')}`;
}

/** An OVH answer that was not a success. Only its status and OVH's fixed error code are kept, never its message. */
class Refused extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
  ) {
    super(`OVH US request failed (HTTP ${status}).`);
  }
}

export type OvhNeed = 'rent' | 'inspect' | 'release';
/** Each call an operation makes, with `*` where an id goes; the key's rules must allow every one (PANT-3392). */
const needed: Record<OvhNeed, readonly string[]> = {
  rent: [
    'GET /me/payment/method',
    'POST /order/cart',
    'POST /order/cart/*/assign',
    'POST /order/cart/*/vps',
    'POST /order/cart/*/item/*/configuration',
    'GET /order/cart/*/checkout',
    'POST /order/cart/*/checkout',
    'GET /me/order/*/details',
    'GET /me/order/*/details/*',
  ],
  inspect: ['GET /vps/*'],
  release: ['POST /vps/*/terminate', 'POST /vps/*/confirmTermination'],
};
const credentialInfo = z.object({
  status: z.string(),
  rules: z.array(z.object({ method: z.string(), path: z.string() })).max(500),
});

/** The calls `need` makes that `rules` (from GET /auth/currentCredential) do not allow, as "METHOD /path". */
export function missingRights(rules: readonly { method: string; path: string }[], need: OvhNeed): string[] {
  return needed[need].filter((call) => {
    const [method, path = ''] = call.split(' ');
    return !rules.some((rule) => {
      if (rule.method !== method) return false;
      // In an OVH rule "*" stands for any run of characters, slashes included.
      const pattern = rule.path
        .split('*')
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*');
      return new RegExp(`^${pattern}$`).test(path);
    });
  });
}

/** What to redo, in Cardea's own words; never OVH's (PANT-3392). */
const REDO = {
  keys: `OVH did not accept the keys. Make new ones (step 3) and type the three values again: ${OVH_KEY_PAGE}`,
  expired: `These OVH keys have expired or were never confirmed on the key page. Make new ones (step 3) and type the three values again: ${OVH_KEY_PAGE}`,
  rights: (missing: readonly string[]) =>
    `These OVH keys lack rights Cardea needs: ${missing.join(', ')}. Make new ones from the key page link, which fills them in (step 3), and type the three values again: ${OVH_KEY_PAGE}`,
  payment:
    'Your OVH account has no payment method yet. Add one under Billing (step 2), then try again: https://us.ovhcloud.com/manager/',
  silent: 'OVH did not answer. Try again in a few minutes.',
} as const;

const id = z.number().int().positive();
const usd = z.object({ currencyCode: z.literal('USD'), value: z.number().nonnegative().max(100000) });
/** Whole cents, so 10.1 and "10.10" compare equal. */
const cents = (amount: number | string) => Math.round(Number(amount) * 100);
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
      /** OVH US leaves this at 0: sales tax depends on the account's address and shows at checkout. */
      tax: z.number().int().nonnegative().optional(),
      commitment: z.number(),
      capacities: z.array(z.string()),
    }),
  ),
});

export function ovhUs(send: typeof fetch = fetch): HostAdapter {
  /** Seconds OVH's clock is ahead of this machine's: a signature with the wrong time is refused. */
  let ahead: number | undefined;
  async function signed(
    credential: string,
    method: string,
    url: string,
    body: string,
  ): Promise<Record<string, string>> {
    const [application, secret, consumer] = credential.split(':');
    if (!application || !secret || !consumer) return { Authorization: `Bearer ${credential}` };
    ahead ??= z.number().parse(await request('/auth/time')) - Math.floor(Date.now() / 1000);
    const time = Math.floor(Date.now() / 1000) + ahead;
    return {
      'X-Ovh-Application': application,
      'X-Ovh-Consumer': consumer,
      'X-Ovh-Timestamp': String(time),
      'X-Ovh-Signature': ovhSignature(secret, consumer, method, url, body, time),
    };
  }
  async function request(path: string, token?: Secret, body?: object): Promise<unknown> {
    const method = body ? 'POST' : 'GET';
    const text = body ? JSON.stringify(body) : '';
    const response = await send(api + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: {
        'Content-Type': 'application/json',
        ...(token ? await signed(token.reveal(), method, api + path, text) : {}),
      },
      ...(body ? { body: text } : {}),
    });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => undefined);
      const code = z.object({ errorCode: z.string().regex(/^[A-Z_]{1,40}$/) }).safeParse(body);
      throw new Refused(response.status, code.success ? code.data.errorCode : undefined);
    }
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
    // Catalog amounts are hundred-millionths of a currency unit. Only the month-to-month price, with no commitment.
    const monthlyUsd = (rate.price / 100000000).toFixed(2);
    if (!rate.tax || rate.tax % 1000000 !== 0) return { provider: OVH, plan: 'VPS-2', region, monthlyUsd };
    const taxUsd = (rate.tax / 100000000).toFixed(2);
    const totalUsd = ((rate.price + rate.tax) / 100000000).toFixed(2);
    return { provider: OVH, plan: 'VPS-2', region, monthlyUsd, taxUsd, totalUsd };
  }
  /**
   * Before anything is ordered or changed: the keys are OVH's, still valid, allow every call `need` makes, and
   * (to rent) the account has something to pay with. Throws `KeyProblem` naming the step to redo (PANT-3392).
   */
  async function check(need: OvhNeed, token: Secret): Promise<void> {
    const ask = (path: string) =>
      request(path, token).catch((error: unknown) => {
        const status = error instanceof Refused ? error.status : 0;
        const code = error instanceof Refused ? error.code : undefined;
        if (code === 'INVALID_CREDENTIAL') throw new KeyProblem('Keys expired.', REDO.expired);
        if (code === 'NOT_GRANTED_CALL')
          throw new KeyProblem('Keys lack rights.', REDO.rights([`GET ${path.split('?')[0]}`]));
        if (status === 400 || status === 401 || status === 403) throw new KeyProblem('Keys refused.', REDO.keys);
        throw new OrderNotPlaced('OVH did not answer.', REDO.silent);
      });
    if (token.reveal().includes(':')) {
      // The key page's three values: OVH says what the key may do, so a missing right is named before ordering.
      const parsed = credentialInfo.safeParse(await ask('/auth/currentCredential'));
      if (!parsed.success) throw new OrderNotPlaced('OVH did not answer.', REDO.silent);
      if (parsed.data.status !== 'validated') throw new KeyProblem('Keys expired.', REDO.expired);
      const missing = missingRights(parsed.data.rules, need);
      if (missing.length > 0) throw new KeyProblem('Keys lack rights.', REDO.rights(missing));
    } else {
      // An OAuth access token's rights cannot be read; one call shows whether OVH takes it at all.
      await ask('/me');
    }
    if (need !== 'rent') return;
    const methods = await ask('/me/payment/method?status=VALID');
    if (Array.isArray(methods) && methods.length === 0) throw new KeyProblem('No payment method.', REDO.payment);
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
    check,
    quote,
    async rent(offer, token) {
      const current = await quote(offer.region);
      if (offer.provider !== OVH || offer.plan !== current.plan || offer.monthlyUsd !== current.monthlyUsd)
        throw new OrderNotPlaced('Offer changed. Request a new quote.');
      await check('rent', token);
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
      const { prices } = z
        .object({ prices: z.object({ withoutTax: usd, tax: usd, withTax: usd }) })
        .parse(await request(checkout, token));
      // Before tax it is the quoted month: a price for a longer term paid in advance never gets this far.
      if (cents(prices.withoutTax.value) !== cents(offer.monthlyUsd))
        throw new OrderNotPlaced('Checkout price differs from the approved amount.');
      // Sales tax shows only here. Up to the approved total the order goes through; above it nothing is bought.
      if (cents(prices.withTax.value) > cents(offer.totalUsd ?? offer.monthlyUsd))
        throw new TotalAboveApproved({
          monthlyUsd: offer.monthlyUsd,
          taxUsd: (cents(prices.tax.value) / 100).toFixed(2),
          totalUsd: (cents(prices.withTax.value) / 100).toFixed(2),
        });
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
  guide: ovhGuide,
  async doctor() {
    return [{ level: 'ok', message: 'OVH US uses a terminal token per operation. No saved credentials.' }];
  },
  async create() {
    return ovhUs();
  },
};
