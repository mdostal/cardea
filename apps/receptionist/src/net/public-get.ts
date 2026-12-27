// One GET of a public https address, for the few places that read something from the internet that an
// operator named: a character's pictures and the page a knowledge draft is written from. A private,
// local or reserved address is never reached: the check is on the addresses handed to the socket, so a
// name that resolves differently a moment later gains nothing. No redirect is followed here.
import { lookup } from 'node:dns';
import https from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';

export const PUBLIC_GET_TIMEOUT_MS = 15_000;

export interface PublicAnswer {
  status: number;
  contentType: string | undefined;
  /** Where a redirect points, as the server wrote it. */
  location: string | undefined;
  /** Empty unless the status is 200. */
  body: Buffer;
}

/** The address was not public, the answer was too large, or the server could not be read. Says no more. */
export class PublicGetError extends Error {
  override name = 'PublicGetError';
  constructor() {
    super('the address could not be read');
  }
}

/** True for an https address by name: no credentials, no other port, no IP literal, no local name. */
export function isPublicHttps(url: URL): boolean {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return (
    url.protocol === 'https:' &&
    url.username === '' &&
    url.password === '' &&
    isIP(host) === 0 &&
    !/(^|\.)(localhost|local|internal)\.?$/i.test(host)
  );
}

// Checks the addresses the socket is given. A DNS preflight would leave a second, unchecked resolution.
const publicLookup: https.RequestOptions['lookup'] = (host, options, done) => {
  lookup(host, { all: true }, (error, addresses) => {
    const allowed = addresses?.filter(({ address }) => ipaddr.parse(address).range() === 'unicast');
    const first = allowed?.[0];
    if (error || !first) return done(new PublicGetError(), '', 0);
    if (options.all) done(null, allowed);
    else done(null, first.address, first.family);
  });
};

export function publicGet(url: URL, headers: Record<string, string>, limit: number): Promise<PublicAnswer> {
  return new Promise((resolve, reject) => {
    const refuse = () => reject(new PublicGetError());
    const req = https.get(
      url,
      {
        headers,
        agent: false,
        signal: AbortSignal.timeout(PUBLIC_GET_TIMEOUT_MS),
        lookup: publicLookup,
      },
      (res) => {
        const answer = {
          status: res.statusCode ?? 0,
          contentType: res.headers['content-type'],
          location: res.headers.location,
        };
        if (answer.status !== 200) {
          res.destroy();
          resolve({ ...answer, body: Buffer.alloc(0) });
          return;
        }
        if (Number(res.headers['content-length']) > limit) {
          res.destroy();
          refuse();
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('error', refuse);
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > limit) {
            res.destroy();
            refuse();
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => (res.complete ? resolve({ ...answer, body: Buffer.concat(chunks) }) : refuse()));
      },
    );
    req.on('error', refuse);
  });
}

/** What `publicSend` got back: the status and the body whatever the status, up to the limit. */
export interface PublicReply {
  status: number;
  body: Buffer;
}

/**
 * One POST or DELETE to a public https address, with the same address check as `publicGet`. The body
 * is read whatever the status, because an API answers its errors in it (Flayr's device link).
 */
export function publicSend(
  url: URL,
  request: { method: 'POST' | 'DELETE'; headers: Record<string, string>; body?: string },
  limit: number,
): Promise<PublicReply> {
  return new Promise((resolve, reject) => {
    const refuse = () => reject(new PublicGetError());
    if (!isPublicHttps(url)) return refuse();
    const payload = request.body === undefined ? undefined : Buffer.from(request.body, 'utf8');
    const req = https.request(
      url,
      {
        method: request.method,
        headers: {
          ...request.headers,
          ...(payload !== undefined ? { 'content-length': String(payload.length) } : {}),
        },
        agent: false,
        signal: AbortSignal.timeout(PUBLIC_GET_TIMEOUT_MS),
        lookup: publicLookup,
      },
      (res) => {
        if (Number(res.headers['content-length']) > limit) {
          res.destroy();
          refuse();
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('error', refuse);
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > limit) {
            res.destroy();
            refuse();
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () =>
          res.complete ? resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }) : refuse(),
        );
      },
    );
    req.on('error', refuse);
    req.end(payload);
  });
}
