import { createHash } from 'node:crypto';
import { Secret } from '@cardea/conversation';
import { ovhUs } from '../../src/adapters/host/ovh-us.js';

export const service = 'vps-test.vps.ovh.us';
/** The three values OVH's key page would show, as the fake knows them. */
export const OVH_KEYS = {
  applicationKey: 'sample-app-key',
  applicationSecret: 'sample-app-secret',
  consumerKey: 'sample-consumer-key',
} as const;
export const ovhKeys = () => ({
  applicationKey: Secret.of(OVH_KEYS.applicationKey),
  applicationSecret: Secret.of(OVH_KEYS.applicationSecret),
  consumerKey: Secret.of(OVH_KEYS.consumerKey),
});
// Everything the key page link asks for (ovh-keys.ts `rights`).
export const ALL_RIGHTS = [
  { method: 'GET', path: '/auth/currentCredential' },
  { method: 'GET', path: '/me/payment/method' },
  { method: 'GET', path: '/order/cart/*' },
  { method: 'POST', path: '/order/cart' },
  { method: 'POST', path: '/order/cart/*' },
  { method: 'GET', path: '/me/order/*' },
  { method: 'GET', path: '/vps/*' },
  { method: 'POST', path: '/vps/*/terminate' },
  { method: 'POST', path: '/vps/*/confirmTermination' },
];
/** OVH's clock in the fake runs an hour ahead of this machine's, so only a client that asks /auth/time signs right. */
const SKEW = 3600;

export function fakeOvh(total = 10) {
  const calls: string[] = [];
  const account = {
    status: 'validated',
    rules: [...ALL_RIGHTS],
    payment: [7],
  };
  let released = false;
  let price = 1000000000;
  let failing = false;
  let signed = 0;
  // Bearer sample-access is an OAuth token; otherwise the request must carry OVH's signature over the sample keys.
  function authorised(url: string, method: string, headers: Headers, body: string) {
    if (headers.get('authorization') === 'Bearer sample-access') return 'token';
    if (headers.has('authorization')) return undefined;
    if (headers.get('x-ovh-application') !== OVH_KEYS.applicationKey) return undefined;
    if (headers.get('x-ovh-consumer') !== OVH_KEYS.consumerKey) return undefined;
    const timestamp = Number(headers.get('x-ovh-timestamp'));
    if (Math.abs(timestamp - (Math.floor(Date.now() / 1000) + SKEW)) > 5) return undefined;
    const plain = [OVH_KEYS.applicationSecret, OVH_KEYS.consumerKey, method, url, body, timestamp].join('+');
    if (headers.get('x-ovh-signature') !== `$1$${createHash('sha1').update(plain).digest('hex')}`) return undefined;
    signed += 1;
    return 'keys';
  }
  const host = ovhUs(async (url, init) => {
    const path = String(url).split('/1.0')[1] ?? '';
    const method = init?.method ?? 'GET';
    const key = `${method} ${path}`;
    calls.push(key);
    const json = (body: unknown) => Response.json(body);
    const headers = new Headers(init?.headers);
    if (failing) return new Response('{"message":"Bearer sample-access"}', { status: 500 });
    if (key === 'GET /auth/time') return json(Math.floor(Date.now() / 1000) + SKEW);
    if (path.startsWith('/order/catalog/') && !headers.has('authorization') && !headers.has('x-ovh-application'))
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
    const auth = authorised(String(url), method, headers, typeof init?.body === 'string' ? init.body : '');
    if (!auth) return new Response('{"message":"Invalid signature"}', { status: 403 });
    switch (key) {
      case 'GET /auth/currentCredential':
        return json({ status: account.status, rules: auth === 'keys' ? account.rules : [] });
      case 'GET /me':
        return json({ nichandle: 'sample' });
      case 'GET /me/payment/method?status=VALID':
        return json(account.payment);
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
    /** The OVH account behind the sample keys: credential status, granted rights and valid payment methods. */
    account,
    /** How many requests arrived correctly signed with the sample keys. */
    signed: () => signed,
    released: () => released,
    /** The catalog price moves by one dollar. */
    drift: () => {
      price += 100000000;
    },
    /** Every later call answers HTTP 500 with the token echoed in the body. */
    fail: () => {
      failing = true;
    },
    /** Whether a cart was opened, the first step of any order. */
    ordered: () => calls.some((c) => c.startsWith('POST /order/cart')),
    spent: () => calls.includes('POST /order/cart/cart/checkout'),
  };
}
