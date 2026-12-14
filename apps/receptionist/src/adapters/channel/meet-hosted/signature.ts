// Who may tell the receptionist what was said (J3.103): a request on the public route counts only with
// the service's signature over its exact bytes, made a moment ago.
//
// Read on 2026-12-14 (docs.recall.ai, "Authenticating requests"): `webhook-id`, `webhook-timestamp` and
// `webhook-signature`; the signature is `v1,` and base64 of HMAC-SHA256 over `id.timestamp.body`, keyed
// with the base64 after `whsec_`; more than one, separated by spaces, while a secret is being changed.
//
// Everything fails closed, and no refusal says why.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Secret } from '@cardea/conversation';

const PREFIX = 'whsec_';

/** How far a request's own time may be from this machine's, either way. */
export const FRESH_MS = 5 * 60_000;

/** The key a signing secret holds, or undefined when it is not one. */
function keyOf(secret: string): Buffer | undefined {
  const text = secret.startsWith(PREFIX) ? secret.slice(PREFIX.length) : '';
  return /^[A-Za-z0-9+/]{16,}={0,2}$/.test(text) ? Buffer.from(text, 'base64') : undefined;
}

export const isSigningSecret = (secret: Secret): boolean => keyOf(secret.reveal()) !== undefined;

export interface SignedRequest {
  headers: Readonly<Record<string, string | string[] | undefined>>;
  body: Buffer;
}

/** The signature the service puts on `body`. */
export const signatureOf = (key: Buffer, id: string, timestamp: string, body: Buffer): Buffer =>
  createHmac('sha256', key).update(`${id}.${timestamp}.`).update(body).digest();

/** The id of a request the service signed within `FRESH_MS` of `now`; undefined for any other. */
export function signedBy(secret: Secret, { headers, body }: SignedRequest, now: number): string | undefined {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  const given = headers['webhook-signature'];
  const key = keyOf(secret.reveal());
  if (key === undefined || typeof id !== 'string' || typeof timestamp !== 'string' || typeof given !== 'string') {
    return undefined;
  }
  if (id === '' || id.length > 200 || !/^\d{1,12}$/.test(timestamp)) return undefined;
  if (Math.abs(now - Number(timestamp) * 1000) > FRESH_MS) return undefined;
  const expected = signatureOf(key, id, timestamp, body);
  const matches = given.split(' ').some((one) => {
    const [version, text = ''] = one.split(',');
    const signature = Buffer.from(text, 'base64');
    return version === 'v1' && signature.length === expected.length && timingSafeEqual(signature, expected);
  });
  return matches ? id : undefined;
}
