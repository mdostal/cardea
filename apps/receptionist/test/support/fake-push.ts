// A fake push service and the browsers behind it (s12-push). Each `subscribe()` is one browser: it
// makes its own P-256 key and auth secret, as a browser does, so the fake can decrypt what the
// `webpush` adapter sent (RFC 8291) and check its VAPID signature (RFC 8292). Nothing leaves the
// process: the adapter is given `fetch` from here.
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import type { PushSubscriptionTarget } from '../../src/contracts/push.js';

export interface SentPush {
  endpoint: string;
  headers: Record<string, string>;
  body: Buffer;
  status: number;
}

export interface FakePushService {
  /** A new browser subscription on this push service. */
  subscribe(): PushSubscriptionTarget;
  /** The push service forgets this subscription: its next push answers 410. */
  expire(endpoint: string): void;
  /** Every push the service was handed, in order. */
  readonly sent: SentPush[];
  /** The body of a push as the browser reads it, after decryption. */
  decrypt(push: SentPush): unknown;
  /** Whether the push carries a valid VAPID signature for `publicKey` and its endpoint's origin. */
  signedBy(push: SentPush, publicKey: string): boolean;
  fetch: typeof fetch;
}

interface Browser {
  ecdh: ReturnType<typeof createECDH>;
  auth: Buffer;
  gone: boolean;
}

export function createFakePushService(origin = 'https://push.example.test'): FakePushService {
  const browsers = new Map<string, Browser>();
  const sent: SentPush[] = [];
  let next = 0;

  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const endpoint = String(input);
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries((init?.headers ?? {}) as Record<string, string>))
      headers[key.toLowerCase()] = value;
    const body = Buffer.from(init?.body as Uint8Array);
    const browser = browsers.get(endpoint);
    const status = browser === undefined || browser.gone ? 410 : 201;
    sent.push({ endpoint, headers, body, status });
    return new Response(null, { status });
  }) as typeof fetch;

  return {
    sent,
    fetch: fakeFetch,
    subscribe() {
      next += 1;
      const ecdh = createECDH('prime256v1');
      ecdh.generateKeys();
      const auth = randomBytes(16);
      const endpoint = `${origin}/send/${next}`;
      browsers.set(endpoint, { ecdh, auth, gone: false });
      return {
        endpoint,
        keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') },
      };
    },
    expire(endpoint) {
      const browser = browsers.get(endpoint);
      if (browser) browser.gone = true;
    },
    decrypt(push) {
      const browser = browsers.get(push.endpoint);
      if (browser === undefined) throw new Error('no browser for this endpoint');
      if (push.headers['content-encoding'] !== 'aes128gcm') throw new Error('not aes128gcm');
      const salt = push.body.subarray(0, 16);
      const idLength = push.body.readUInt8(20);
      const sender = push.body.subarray(21, 21 + idLength);
      const record = push.body.subarray(21 + idLength);
      const receiver = browser.ecdh.getPublicKey();
      const shared = browser.ecdh.computeSecret(sender);
      const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), receiver, sender]);
      const ikm = Buffer.from(hkdfSync('sha256', shared, browser.auth, keyInfo, 32));
      const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
      const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
      const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
      decipher.setAuthTag(record.subarray(record.length - 16));
      const padded = Buffer.concat([decipher.update(record.subarray(0, record.length - 16)), decipher.final()]);
      const end = padded.lastIndexOf(2);
      if (end < 0) throw new Error('no record delimiter');
      return JSON.parse(padded.subarray(0, end).toString('utf8'));
    },
    signedBy(push, publicKey) {
      const match = /^vapid t=([^,]+), k=(.+)$/.exec(push.headers.authorization ?? '');
      if (!match || match[2] !== publicKey) return false;
      const [header, claims, signature] = (match[1] as string).split('.');
      const point = Buffer.from(publicKey, 'base64url');
      const key = createPublicKey({
        key: {
          kty: 'EC',
          crv: 'P-256',
          x: point.subarray(1, 33).toString('base64url'),
          y: point.subarray(33, 65).toString('base64url'),
        },
        format: 'jwk',
      });
      const ok = verify(
        'sha256',
        Buffer.from(`${header}.${claims}`),
        { key, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature ?? '', 'base64url'),
      );
      const aud = (JSON.parse(Buffer.from(claims ?? '', 'base64url').toString('utf8')) as { aud?: string }).aud;
      return ok && aud === new URL(push.endpoint).origin;
    },
  };
}
