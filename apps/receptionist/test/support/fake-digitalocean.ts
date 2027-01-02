// A fake DigitalOcean API v2: three US regions (one unavailable), Droplet sizes of several kinds, Debian
// and other images, and the operator's SSH keys. Sizes come back over two pages, as the real list pages.
// Every call needs the token, as the real API does, the size and region lists included.
import { digitalocean } from '../../src/adapters/host/digitalocean.js';
import type { HostAdapter } from '../../src/contracts/host.js';

export const DO_TOKEN = 'sample-digitalocean-token';
const DROPLET = 3164494;
const KEY_ID = 512189;
const OPERATOR_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTests operator@laptop';
const ALL = ['nyc3', 'sfo3', 'tor1'];

export function fakeDigitalOcean(
  options: { key?: string; keys?: { id: number; public_key: string }[]; debian?: boolean } = {},
) {
  const calls: string[] = [];
  const bodies: Record<string, unknown> = {};
  let monthly = 24;
  let server: 'none' | 'created' | 'deleted' = 'none';
  let failing = false;
  const keys = [...(options.keys ?? [])];
  const real = digitalocean(async (url, init) => {
    const { pathname, searchParams } = new URL(String(url));
    const method = init?.method ?? 'GET';
    const key = `${method} ${pathname}`;
    const page = searchParams.get('page') ?? '1';
    calls.push(`${key}${page !== '1' ? `#${page}` : ''}`);
    if (init?.body) bodies[key] = JSON.parse(String(init.body));
    const json = (body: unknown, status = 200) => Response.json(body, { status });
    if (failing) return new Response(`{"id":"server_error","message":"${DO_TOKEN}"}`, { status: 500 });
    if (new Headers(init?.headers).get('authorization') !== `Bearer ${DO_TOKEN}`)
      return json({ id: 'unauthorized', message: 'Unable to authenticate you.' }, 401);
    const droplet = `/v2/droplets/${DROPLET}`;
    const last = { links: {}, meta: { total: 0 } };
    switch (key) {
      case 'GET /v2/regions':
        return json({
          regions: [
            { slug: 'nyc3', name: 'New York 3', available: true, sizes: [] },
            { slug: 'sfo3', name: 'San Francisco 3', available: true, sizes: [] },
            { slug: 'nyc1', name: 'New York 1', available: false, sizes: [] },
          ],
          ...last,
        });
      case 'GET /v2/sizes':
        if (page === '1')
          return json({
            sizes: [
              size('s-1vcpu-1gb', 1, 1024, 6, ALL),
              size('s-2vcpu-4gb', 2, 4096, monthly, ['nyc3', 'sfo3', 'nyc1']),
              size('s-4vcpu-8gb', 4, 8192, 48, ['nyc3']),
            ],
            links: { pages: { next: 'https://api.digitalocean.com/v2/sizes?page=2&per_page=200' } },
            meta: { total: 6 },
          });
        return json({
          sizes: [
            size('c-2', 2, 4096, 42, ['sfo3']),
            size('gpu-h100x1-80gb', 20, 245760, 2522.88, ['nyc3', 'tor1']),
            { ...size('s-2vcpu-4gb-amd', 2, 4096, 28, ['nyc3']), available: false },
          ],
          links: { pages: { prev: 'https://api.digitalocean.com/v2/sizes?page=1&per_page=200' } },
          meta: { total: 6 },
        });
      case 'GET /v2/images':
        return json({
          images: [
            { id: 1001, slug: 'debian-12-x64', distribution: 'Debian', name: '12 x64', regions: ALL },
            { id: 1002, slug: 'debian-13-x64', distribution: 'Debian', name: '13 x64', regions: ALL },
            { id: 1003, slug: 'ubuntu-24-04-x64', distribution: 'Ubuntu', name: '24.04 (LTS) x64', regions: ALL },
          ].filter((i) => options.debian !== false || i.distribution !== 'Debian'),
          ...last,
        });
      case 'GET /v2/account/keys':
        return json({ ssh_keys: keys, ...last });
      case 'POST /v2/account/keys': {
        const { public_key } = bodies[key] as { public_key: string };
        keys.push({ id: KEY_ID, public_key });
        return json({ ssh_key: { id: KEY_ID, name: 'cardea', public_key, fingerprint: 'aa:bb' } }, 201);
      }
      case 'POST /v2/droplets':
        server = 'created';
        return json({ droplet: { id: DROPLET, name: 'cardea-nyc3', status: 'new' } }, 202);
      case `GET ${droplet}`:
        if (server !== 'created') return json({ id: 'not_found', message: 'The resource was not found.' }, 404);
        return json({ droplet: { id: DROPLET, name: 'cardea-nyc3', status: 'active' } });
      case `DELETE ${droplet}`:
        server = 'deleted';
        return new Response(null, { status: 204 });
      default:
        return json({ id: 'not_found', message: key }, 404);
    }
  });
  // The operator hands the key over with the order (D265); these tests give the fake's, unless the offer has one.
  const host: HostAdapter = {
    ...real,
    rent: (offer, token) => real.rent({ publicKey: options.key ?? OPERATOR_KEY, ...offer }, token),
  };
  return {
    calls,
    bodies,
    host,
    service: String(DROPLET),
    keyId: KEY_ID,
    operatorKey: OPERATOR_KEY,
    /** DigitalOcean changes the monthly price of s-2vcpu-4gb. */
    drift: (next = 26) => {
      monthly = next;
    },
    /** Every later call answers HTTP 500 with the token echoed in the body. */
    fail: () => {
      failing = true;
    },
    spent: () => server !== 'none',
    released: () => server === 'deleted',
  };
}

function size(slug: string, vcpus: number, memory: number, price_monthly: number, regions: string[]) {
  return {
    slug,
    vcpus,
    memory,
    disk: 80,
    transfer: 4,
    price_monthly,
    price_hourly: price_monthly / 672,
    available: true,
    regions,
    description: 'Basic',
  };
}
