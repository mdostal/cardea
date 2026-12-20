import { lookup } from 'node:dns';
import https from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { CHARACTER_IMAGE_MAX_BYTES } from '../../character/format.js';

const endpoint = 'https://flayr.social/api/v2/characters';
const refused = () => new Error('Flayr read failed. Check the key and character access.');

// Check the addresses actually passed to the socket. A separate DNS preflight
// would leave a second, unchecked resolution at connect time.
export const flayrTransport = {
  async get(url: URL, headers: Record<string, string>, limit: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const req = https.get(
        url,
        {
          headers,
          agent: false,
          signal: AbortSignal.timeout(15000),
          lookup(host, options, done) {
            lookup(host, { all: true }, (error, addresses) => {
              const allowed = addresses?.filter(({ address }) => ipaddr.parse(address).range() === 'unicast');
              const first = allowed?.[0];
              if (error || !first) return done(refused(), '', 0);
              if (options.all) done(null, allowed);
              else done(null, first.address, first.family);
            });
          },
        },
        (res) => {
          // Never follow redirects, including redirects from the authenticated API.
          if (res.statusCode !== 200 || Number(res.headers['content-length']) > limit) {
            res.destroy();
            reject(refused());
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('error', () => reject(refused()));
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > limit) {
              res.destroy();
              reject(refused());
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => (res.complete ? resolve(Buffer.concat(chunks)) : reject(refused())));
        },
      );
      req.on('error', () => reject(refused()));
    });
  },
};

export async function readFlayr(key: string, path: string): Promise<unknown> {
  try {
    const bytes = await flayrTransport.get(
      new URL(endpoint + path),
      { Authorization: `Bearer ${key}` },
      2 * 1024 * 1024,
    );
    const body = bytes.toString('utf8');
    if (body.includes(key)) throw refused();
    return JSON.parse(body);
  } catch {
    throw refused();
  }
}

export async function readAsset(raw: string, limit = CHARACTER_IMAGE_MAX_BYTES) {
  const url = new URL(raw);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    isIP(host) ||
    /(^|\.)(localhost|local)\.?$/i.test(host)
  )
    throw refused();
  return flayrTransport.get(url, {}, limit);
}
