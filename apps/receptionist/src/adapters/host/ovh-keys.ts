// OVH US keys from OVH's own key page, and the walkthrough that gets them (PANT-3358).
//
// OVH's key page (https://api.us.ovhcloud.com/createToken/) makes an application key, an application secret
// and a consumer key in one form, with the rights and the validity read from its link. Requests are signed with
// OVH's documented signature: "$1$" + SHA1 hex of AS+CK+METHOD+URL+BODY+TIMESTAMP joined by "+", where the
// timestamp is OVH's server time (GET /auth/time). The keys are typed at hidden prompts, used for the one
// operation and never saved.
import { createHash } from 'node:crypto';
import type { Secret } from '@cardea/conversation';

export const OVH_SIGNUP = 'https://us.ovhcloud.com/auth/signup/';
export const OVH_PAYMENT = 'https://manager.us.ovhcloud.com/#/dedicated/billing/payment/method';
export const OVH_KEY_PAGE = 'https://api.us.ovhcloud.com/createToken/';
/** One day: long enough for one rental and its install, short enough that a lost key soon stops working. */
export const KEY_VALIDITY_SECONDS = 86400;

/** The three values OVH's key page shows. */
export interface OvhKeys {
  applicationKey: Secret;
  applicationSecret: Secret;
  consumerKey: Secret;
}

export type OvhNeed = 'rent' | 'inspect' | 'release';
type Method = 'GET' | 'POST';
type Right = readonly [Method, string];

// What each operation calls, as one sample path per call; a key's rules must allow every one.
const calls: Record<OvhNeed, readonly Right[]> = {
  rent: [
    ['GET', '/me/payment/method'],
    ['POST', '/order/cart'],
    ['POST', '/order/cart/c/assign'],
    ['POST', '/order/cart/c/vps'],
    ['POST', '/order/cart/c/item/1/configuration'],
    ['GET', '/order/cart/c/checkout'],
    ['POST', '/order/cart/c/checkout'],
    ['GET', '/me/order/1/details'],
    ['GET', '/me/order/1/details/1'],
  ],
  inspect: [['GET', '/vps/s']],
  release: [
    ['POST', '/vps/s/terminate'],
    ['POST', '/vps/s/confirmTermination'],
  ],
};

// The rights the key page link fills in: the calls above and nothing else.
const rights: readonly Right[] = [
  ['GET', '/auth/currentCredential'],
  ['GET', '/me/payment/method'],
  ['GET', '/order/cart/*'],
  ['POST', '/order/cart'],
  ['POST', '/order/cart/*'],
  ['GET', '/me/order/*'],
  ['GET', '/vps/*'],
  ['POST', '/vps/*/terminate'],
  ['POST', '/vps/*/confirmTermination'],
];

/** The key page with Cardea's name, the rights it needs and a one-day validity filled in. */
export function keyPageLink(): string {
  const query = [
    ...rights.map(([method, path]) => `${method}=${path}`),
    `duration=${KEY_VALIDITY_SECONDS}`,
    'applicationName=cardea',
    'applicationDescription=Cardea%20server%20rental',
  ];
  return `${OVH_KEY_PAGE}?${query.join('&')}`;
}

/** The numbered steps, word for word the same on the browser wizard page and at the terminal. */
export function ovhWalkthrough(): string {
  return [
    'Renting from OVH US takes four steps:',
    `1. Create an OVH US account (skip if you have one): ${OVH_SIGNUP}`,
    `2. Add a payment method to it: ${OVH_PAYMENT}`,
    '3. Open OVH’s key page, sign in and press Create keys; the rights and a one-day validity are filled in:',
    `   ${keyPageLink()}`,
    '4. At the terminal (cardea approve <id> for a rental set up in the wizard), paste the application key, application secret and consumer key at the hidden prompts.',
    'Cardea uses the keys for that one operation and does not save them. An OVH OAuth access token also works: paste it as the application key and leave the other two blank.',
  ].join('\n');
}

/** OVH's request signature (documented at "First steps with the OVHcloud APIs"). */
export function ovhSignature(
  applicationSecret: string,
  consumerKey: string,
  method: string,
  url: string,
  body: string,
  timestamp: number,
): string {
  const text = [applicationSecret, consumerKey, method, url, body, String(timestamp)].join('+');
  return `$1$${createHash('sha1').update(text).digest('hex')}`;
}

function allows(rule: { method: string; path: string }, [method, path]: Right): boolean {
  if (rule.method !== method) return false;
  // "*" in an OVH rule stands for any run of characters, slashes included.
  const pattern = rule.path
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${pattern}$`).test(path);
}

/** The calls `need` makes that `rules` do not allow, as "METHOD path" with the sample segments shown as *. */
export function missingRights(rules: readonly { method: string; path: string }[], need: OvhNeed): string[] {
  return calls[need]
    .filter((call) => !rules.some((rule) => allows(rule, call)))
    .map(([method, path]) => `${method} ${path.replace(/\/(c|s|1)(?=\/|$)/g, '/*')}`);
}

// Which step of the walkthrough fixes each problem, in the words the person reads.
export const redo = {
  keys: 'OVH did not accept these keys. Redo step 3 (open the key page and create new keys), then paste all three values. Nothing was ordered or changed.',
  expired:
    'These OVH keys have expired or were never confirmed. Redo step 3 (open the key page and create new keys). Nothing was ordered or changed.',
  rights: (missing: string[]) =>
    `These OVH keys are missing rights Cardea needs (${missing.join(', ')}). Redo step 3 with the link from the walkthrough, which fills them in. Nothing was ordered or changed.`,
  payment:
    'The OVH account has no valid payment method. Redo step 2 (add a payment method), then approve again. Nothing was ordered or changed.',
  partial:
    'Paste all three values from OVH’s key page (step 3), or an OAuth access token as the application key alone.',
} as const;
