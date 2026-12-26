// Links the install's one Flayr account with a device code (S20, RFC 8628). Cardea asks Flayr for a code,
// a person approves it on Flayr's link page, and Cardea polls until a read key arrives or the code runs out.
// D112 (b): the key is written to the install's secret store the moment it arrives. Trust rules:
// - only a person at the terminal (`cardea character flayr link`) or in the signed-in browser (its person
//   route) starts a link; there is no operation for it, so the operator API and MCP have no form of it;
// - the key goes from Flayr's answer to the secret store and nowhere else: no return value, log line,
//   event, error message or audit row holds it, and nothing reads it back;
// - unlinking asks Flayr to revoke the key, then removes it, whether Flayr answered or not.
import { hostname } from 'node:os';
import { flayrTransport } from '../adapters/character/flayr-http.js';
import type { HomePath } from '../home/resolve.js';
import { flayrBaseUrl, readFlayrKey, removeFlayrKeys, storeFlayrKey } from './flayr-account.js';

export const FLAYR_LINK_CLIENT = 'cardea';
export const FLAYR_LINK_SCOPE = 'characters:read characters:export';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
/** A code lasts ten minutes at most, whatever Flayr says. */
export const FLAYR_LINK_MAX_SECONDS = 600;
const ANSWER_LIMIT = 16 * 1024;

/** What a person reads when Flayr has no device link to start (it answers 404). */
export const FLAYR_CANNOT_LINK = 'Flayr cannot start links yet. Paste a read key instead.';

/** A link that could not go on. The message is ours and never quotes Flayr's answer. */
export class FlayrLinkError extends Error {
  override name = 'FlayrLinkError';
}

/** What a person is shown: the code and where to approve it. Never the device code, which only Cardea holds. */
export interface FlayrLinkCode {
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  /** When the code runs out, in milliseconds since the epoch. */
  expires_at: number;
}

/** A started link: what the person is shown, and what the poll needs. */
export interface FlayrLinkGrant {
  code: FlayrLinkCode;
  deviceCode: string;
  base: string;
  /** Seconds between polls, as Flayr asked. */
  interval: number;
}

export type FlayrLinkEnd = 'linked' | 'expired' | 'denied';

/** How the poll waits and tells the time; tests hand in their own. */
export interface FlayrLinkClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

const realClock: FlayrLinkClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** One printable line with no spaces: what a code, an address or a key may be. */
const printable = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && /^[\x21-\x7e]+$/.test(value);

/** The name Flayr shows next to the key, so a person knows which machine holds it. */
function machineName(): string {
  const name = `Cardea on ${hostname().replace(/[^\x20-\x7e]/g, '')}`.trim();
  return name.slice(0, 40);
}

async function post(base: string, path: string, body: unknown, bearer?: string) {
  const reply = await flayrTransport
    .send(
      new URL(base + path),
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          ...(bearer !== undefined ? { authorization: `Bearer ${bearer}` } : {}),
        },
        body: JSON.stringify(body),
      },
      ANSWER_LIMIT,
    )
    .catch(() => undefined);
  if (reply === undefined) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(reply.body.toString('utf8'));
  } catch {
    json = undefined;
  }
  return {
    status: reply.status,
    json: (typeof json === 'object' && json !== null ? json : {}) as Record<string, unknown>,
  };
}

/** True when `uri` is an https address on Flayr's own host, so the page opened is Flayr's. */
function onFlayr(uri: string, base: string): boolean {
  try {
    const url = new URL(uri);
    return url.protocol === 'https:' && url.host === new URL(base).host;
  } catch {
    return false;
  }
}

/** Asks Flayr for a device code. `base` defaults to the `flayr.base_url` setting of `home`. */
export async function startFlayrLink(home: HomePath, opts: { base?: string; now?: () => number } = {}) {
  const base = opts.base ?? (await flayrBaseUrl(home));
  const answer = await post(base, '/api/v2/link/device', {
    client: FLAYR_LINK_CLIENT,
    scope: FLAYR_LINK_SCOPE,
    machine_name: machineName(),
  });
  if (answer === undefined) throw new FlayrLinkError('Flayr could not be reached. Try again in a moment.');
  // Flayr without a device link yet answers 404 (PANT-3536): trying again cannot work, a key can.
  if (answer.status === 404) throw new FlayrLinkError(FLAYR_CANNOT_LINK);
  if (answer.status !== 200) throw new FlayrLinkError('Flayr did not start a link. Try again, or use a key instead.');
  const { device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval } = answer.json;
  if (
    !printable(device_code, 512) ||
    !printable(user_code, 32) ||
    !printable(verification_uri, 512) ||
    !onFlayr(verification_uri, base)
  ) {
    throw new FlayrLinkError('Flayr answered with something Cardea cannot use. Try again, or use a key instead.');
  }
  const complete =
    printable(verification_uri_complete, 512) && onFlayr(verification_uri_complete, base)
      ? verification_uri_complete
      : `${verification_uri}?code=${encodeURIComponent(user_code)}`;
  const seconds =
    typeof expires_in === 'number' && expires_in > 0
      ? Math.min(expires_in, FLAYR_LINK_MAX_SECONDS)
      : FLAYR_LINK_MAX_SECONDS;
  const every = typeof interval === 'number' && interval >= 1 ? Math.min(Math.ceil(interval), 60) : 5;
  const grant: FlayrLinkGrant = {
    code: {
      user_code,
      verification_uri,
      verification_uri_complete: complete,
      expires_at: (opts.now ?? Date.now)() + seconds * 1000,
    },
    deviceCode: device_code,
    base,
    interval: every,
  };
  return grant;
}

/**
 * Polls Flayr at its interval until the key arrives, the person turns it down or the code runs out. A
 * `slow_down` adds five seconds, as RFC 8628 says. The key is stored on arrival and is not returned.
 */
export async function pollFlayrLink(
  home: HomePath,
  grant: FlayrLinkGrant,
  clock: FlayrLinkClock = realClock,
  signal?: AbortSignal,
): Promise<FlayrLinkEnd> {
  let interval = grant.interval;
  for (;;) {
    await clock.sleep(interval * 1000);
    if (signal?.aborted) throw new FlayrLinkError('The link was stopped.');
    if (clock.now() >= grant.code.expires_at) return 'expired';
    const answer = await post(grant.base, '/api/v2/link/token', {
      grant_type: DEVICE_GRANT,
      device_code: grant.deviceCode,
      client: FLAYR_LINK_CLIENT,
    });
    // Flayr out of reach for a moment: ask again at the next turn.
    if (answer === undefined) continue;
    if (answer.status === 200) {
      const key = answer.json.access_token;
      if (!printable(key, 4096)) throw new FlayrLinkError('Flayr sent a key Cardea cannot store. Use a key instead.');
      await storeFlayrKey(home, key);
      return 'linked';
    }
    const error = answer.json.error;
    if (error === 'authorization_pending') continue;
    if (error === 'slow_down') {
      interval += 5;
      continue;
    }
    if (error === 'expired_token') return 'expired';
    if (error === 'access_denied') return 'denied';
    throw new FlayrLinkError('Flayr ended the link. Try again, or use a key instead.');
  }
}

/** Starts a link, hands the code to `show`, and polls to the end. What the terminal command runs. */
export async function linkFlayr(
  home: HomePath,
  show: (code: FlayrLinkCode) => void | Promise<void>,
  opts: { base?: string; clock?: FlayrLinkClock; signal?: AbortSignal } = {},
): Promise<FlayrLinkEnd> {
  const clock = opts.clock ?? realClock;
  const grant = await startFlayrLink(home, { ...(opts.base !== undefined ? { base: opts.base } : {}), now: clock.now });
  await show(grant.code);
  return pollFlayrLink(home, grant, clock, opts.signal);
}

/**
 * Asks Flayr to revoke the install's key and removes every Flayr key of the install. `revoked` is false when
 * there was no key, Flayr was out of reach, or the key was not one a link made (a pasted key is revoked on Flayr).
 */
export async function unlinkFlayr(home: HomePath, opts: { base?: string } = {}) {
  const key = await readFlayrKey(home);
  if (key === undefined) return { linked: false, revoked: false };
  const base = opts.base ?? (await flayrBaseUrl(home));
  const reply = await flayrTransport
    .send(
      new URL(`${base}/api/v2/link/key`),
      { method: 'DELETE', headers: { authorization: `Bearer ${key}`, accept: 'application/json' } },
      ANSWER_LIMIT,
    )
    .catch(() => undefined);
  await removeFlayrKeys(home);
  const revoked = reply !== undefined && reply.status >= 200 && reply.status < 300;
  return { linked: true, revoked };
}
