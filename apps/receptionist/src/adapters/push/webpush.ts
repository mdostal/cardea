// The `webpush` adapter of the push port (s12-push): standard Web Push, with no relay of Cardea's own.
// The body is encrypted for the browser as RFC 8291 says (aes128gcm, RFC 8188) and the request is
// signed with the install's VAPID key (RFC 8292), all with `node:crypto`; the push service sees only
// ciphertext. The VAPID keys come from the wizard and live in the secrets backend (push/vapid.ts).
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';
import type { PushPayload, PushPort, PushResult, PushSubscriptionTarget } from '../../contracts/push.js';

export const WEBPUSH_ADAPTER_ID = 'push.webpush';

/** The install's VAPID key pair: the public key uncompressed (65 bytes), the private scalar (32 bytes), base64url. */
export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export interface WebPushOptions {
  vapid: VapidKeys;
  /** The `sub` claim: an `https:` address or a `mailto:` the push service may write to. */
  subject: string;
  /** Tests pass the fake push service's fetch. */
  fetch?: typeof fetch;
  now?: () => number;
  /** How long a push service keeps an undelivered push, in seconds. */
  ttlSeconds?: number;
}

/** A push record holds the whole body: the payload is tiny, so one record of this size always fits. */
const RECORD_SIZE = 4096;
/** A VAPID token is good for 12 hours; push services refuse more than 24. */
const VAPID_TTL_S = 12 * 60 * 60;

const b64u = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');

/** A new P-256 key pair for VAPID, in the form `VapidKeys` keeps. */
export function generateVapidKeys(): VapidKeys {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
}

/** True when `keys` is a usable pair: a 65-byte uncompressed point and the 32-byte scalar that makes it. */
export function validVapidKeys(keys: VapidKeys): boolean {
  try {
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(Buffer.from(keys.privateKey, 'base64url'));
    return ecdh.getPublicKey().equals(Buffer.from(keys.publicKey, 'base64url'));
  } catch {
    return false;
  }
}

/**
 * Encrypts `plaintext` for the browser that holds the subscription keys (RFC 8291 section 3.4): an
 * ephemeral ECDH key, the auth secret, and one aes128gcm record whose header carries the salt and the
 * ephemeral public key.
 */
export function encryptForSubscription(
  keys: PushSubscriptionTarget['keys'],
  plaintext: Buffer,
  draw: { salt?: Buffer; ecdh?: ReturnType<typeof createECDH> } = {},
): Buffer {
  const receiver = Buffer.from(keys.p256dh, 'base64url');
  const auth = Buffer.from(keys.auth, 'base64url');
  if (receiver.length !== 65 || receiver[0] !== 0x04) throw new Error('p256dh is not an uncompressed P-256 point');
  if (auth.length !== 16) throw new Error('auth is not 16 bytes');
  const ecdh = draw.ecdh ?? createECDH('prime256v1');
  if (draw.ecdh === undefined) ecdh.generateKeys();
  const sender = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(receiver);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), receiver, sender]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, auth, keyInfo, 32));
  const salt = draw.salt ?? randomBytes(16);
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  // One record, and it is the last: the delimiter 0x02 and no padding.
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(sender.length, 20);
  return Buffer.concat([header, sender, body, cipher.getAuthTag()]);
}

/** The `Authorization` header for one push service origin (RFC 8292): an ES256 JWT and the public key. */
export function vapidAuthorization(endpoint: string, vapid: VapidKeys, subject: string, nowMs: number): string {
  const publicKey = Buffer.from(vapid.publicKey, 'base64url');
  const key = createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      d: vapid.privateKey,
      x: b64u(publicKey.subarray(1, 33)),
      y: b64u(publicKey.subarray(33, 65)),
    },
    format: 'jwk',
  });
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(
    Buffer.from(
      JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(nowMs / 1000) + VAPID_TTL_S, sub: subject }),
    ),
  );
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64u(signature)}, k=${vapid.publicKey}`;
}

/** The body a push carries: exactly the kind and the id, whatever else the caller's object holds. */
export function pushBody(payload: PushPayload): Buffer {
  return Buffer.from(JSON.stringify({ kind: payload.kind, id: payload.id }), 'utf8');
}

export function createWebPushAdapter(opts: WebPushOptions): PushPort {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const ttl = opts.ttlSeconds ?? 60 * 60;
  return {
    async send(target, payload, sendOpts = {}): Promise<PushResult> {
      try {
        const body = encryptForSubscription(target.keys, pushBody(payload));
        const response = await doFetch(target.endpoint, {
          method: 'POST',
          headers: {
            authorization: vapidAuthorization(target.endpoint, opts.vapid, opts.subject, now()),
            'content-encoding': 'aes128gcm',
            'content-type': 'application/octet-stream',
            ttl: String(ttl),
            urgency: sendOpts.urgent === true ? 'high' : 'normal',
          },
          body: new Uint8Array(body),
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        });
        if (response.status === 404 || response.status === 410) return 'gone';
        return response.ok ? 'sent' : 'failed';
      } catch {
        return 'failed';
      }
    },
  };
}
