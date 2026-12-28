import { OVH_KEY_PAGE, ovhKeys, ovhSignature, ovhUs } from '../../src/adapters/host/ovh-us.js';

export const service = 'vps-test.vps.ovh.us';
/** The three values OVH's key page would show. */
export const KEYS = ['app-key', 'app-secret', 'consumer-key'] as const;
export const SIGNED = ovhKeys(...KEYS);
/** OVH's clock, an hour ahead of the machine's. */
const clock = () => Math.floor(Date.now() / 1000) + 3600;

/** Every right the key page link fills in, as GET /auth/currentCredential lists them. */
export const KEY_PAGE_RIGHTS = (OVH_KEY_PAGE.split('?')[1] ?? '').split('&').map((right) => {
  const [method = '', path = ''] = right.split('=');
  return { method, path };
});

/** `total` is what checkout asks with tax; the price before tax is the catalog's, and the rest is sales tax. */
export function fakeOvh(total = 10) {
  let methods: number[] = [7];
  /** The key behind the three values: OVH's credential status and the rights it was made with. */
  const credential = { status: 'validated', rules: [...KEY_PAGE_RIGHTS] };
  /** OVH's fixed error code for the next refused signed call, if the key itself is the problem. */
  let refusal: string | undefined;
  const calls: string[] = [];
  let released = false;
  let price = 1000000000;
  let failing = false;
  /** Checkout asks for a year paid in advance instead of one month. */
  let yearly = false;
  const host = ovhUs(async (url, init) => {
    if (String(url).endsWith('/auth/time')) return Response.json(clock());
    const path = String(url).split('/1.0')[1] ?? '';
    const key = `${init?.method} ${path}`;
    calls.push(key);
    const json = (body: unknown) => Response.json(body);
    if (failing) return new Response('{"message":"Bearer sample-access"}', { status: 500 });
    if (path.startsWith('/order/catalog/') && !new Headers(init?.headers).has('authorization'))
      return json({
        locale: { currencyCode: 'USD', subsidiary: 'US' },
        plans: [
          {
            planCode: 'vps-2027-model2',
            configurations: [{ name: 'vps_datacenter', values: ['US-EAST-VA', 'US-WEST-OR'] }],
            pricings: [
              {
                interval: 1,
                intervalUnit: 'month',
                mode: 'default',
                commitment: 0,
                capacities: ['renew'],
                price,
              },
            ],
          },
        ],
      });
    const headers = new Headers(init?.headers);
    if (headers.has('x-ovh-application')) {
      // OVH refuses a wrong signature, or one made more than a moment away from its own clock.
      const time = Number(headers.get('x-ovh-timestamp'));
      const right = ovhSignature(KEYS[1], KEYS[2], init?.method ?? '', String(url), String(init?.body ?? ''), time);
      if (Math.abs(time - clock()) > 5 || headers.get('x-ovh-signature') !== right || headers.has('authorization'))
        return new Response('{"message":"Invalid signature"}', { status: 403 });
      if (refusal) return Response.json({ errorCode: refusal, message: 'refused' }, { status: 403 });
    } else if (headers.get('authorization') !== 'Bearer sample-access') throw new Error('Missing token');
    switch (key) {
      case 'GET /auth/currentCredential':
        return json(credential);
      case 'GET /me':
        return json({ nichandle: 'sample' });
      case 'GET /me/payment/method?status=VALID':
        return json(methods);
      case 'POST /order/cart':
        return json({ cartId: 'cart' });
      case 'POST /order/cart/cart/assign':
      case 'POST /order/cart/cart/item/2/configuration':
        return json(null);
      case 'POST /order/cart/cart/vps':
        return json({ itemId: 2 });
      case 'GET /order/cart/cart/checkout': {
        const before = ((yearly ? 12 : 1) * price) / 100000000;
        const usd = (value: number) => ({ currencyCode: 'USD', value, text: `$${value.toFixed(2)}` });
        const withTax = yearly ? before : total;
        return json({ prices: { withoutTax: usd(before), tax: usd(withTax - before), withTax: usd(withTax) } });
      }
      case 'POST /order/cart/cart/checkout':
        return json({ orderId: 42 });
      case 'GET /me/order/42/details':
        return json([3]);
      case 'GET /me/order/42/details/3':
        return json({ domain: service });
      case `GET /vps/${service}`:
        return json({ state: 'running' });
      case `POST /vps/${service}/terminate`:
        return json('requested');
      case `POST /vps/${service}/confirmTermination`:
        released = JSON.parse(String(init?.body)).token === 'sample-email';
        return json('confirmed');
      default:
        throw new Error(key);
    }
  });
  return {
    calls,
    host,
    released: () => released,
    credential,
    /** Every later signed call is refused with OVH's error code, as for an expired key (INVALID_CREDENTIAL). */
    refuse: (code: string) => {
      refusal = code;
    },
    /** Pays again after `noPayment`. */
    pay: () => {
      methods = [7];
    },
    /** Whether a cart was opened, the first step of any order. */
    ordered: () => calls.some((call) => call.startsWith('POST /order/cart')),
    /** The catalog price moves by one dollar. */
    drift: () => {
      price += 100000000;
    },
    /** Checkout asks for a year paid in advance. */
    yearly: () => {
      yearly = true;
    },
    /** The account has nothing to pay with. */
    noPayment: () => {
      methods = [];
    },
    /** Every later call answers HTTP 500 with the token echoed in the body. */
    fail: () => {
      failing = true;
    },
    spent: () => calls.includes('POST /order/cart/cart/checkout'),
  };
}
