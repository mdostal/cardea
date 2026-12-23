import { ovhKeys, ovhSignature, ovhUs } from '../../src/adapters/host/ovh-us.js';

export const service = 'vps-test.vps.ovh.us';
/** The three values OVH's key page would show. */
export const KEYS = ['app-key', 'app-secret', 'consumer-key'] as const;
export const SIGNED = ovhKeys(...KEYS);
/** OVH's clock, an hour ahead of the machine's. */
const clock = () => Math.floor(Date.now() / 1000) + 3600;

export function fakeOvh(total = 10) {
  let methods: number[] = [7];
  const calls: string[] = [];
  let released = false;
  let price = 1000000000;
  let failing = false;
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
    } else if (headers.get('authorization') !== 'Bearer sample-access') throw new Error('Missing token');
    switch (key) {
      case 'GET /me/payment/method?status=VALID':
        return json(methods);
      case 'POST /order/cart':
        return json({ cartId: 'cart' });
      case 'POST /order/cart/cart/assign':
      case 'POST /order/cart/cart/item/2/configuration':
        return json(null);
      case 'POST /order/cart/cart/vps':
        return json({ itemId: 2 });
      case 'GET /order/cart/cart/checkout':
        return json({ prices: { withTax: { currencyCode: 'USD', value: total } } });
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
    /** The catalog price moves by one dollar. */
    drift: () => {
      price += 100000000;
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
