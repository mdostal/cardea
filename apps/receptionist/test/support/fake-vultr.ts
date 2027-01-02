// A fake Vultr API v2: three US regions, cloud compute plans of several sizes and types, Debian and
// other images, and the operator's SSH keys. Plans come back over two pages, as the real list pages.
// Plans, regions and images answer without a token, as the real ones do; everything else needs it.
import { vultr } from '../../src/adapters/host/vultr.js';
import type { HostAdapter } from '../../src/contracts/host.js';

export const VULTR_TOKEN = 'sample-vultr-key';
const INSTANCE = '7d2f4c1a-0000-4000-8000-0000000000cc';
const KEY_ID = '5a1e9c3b-0000-4000-8000-0000000000dd';
const OPERATOR_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTests operator@laptop';

export function fakeVultr(options: { key?: string; keys?: { id: string; ssh_key: string }[]; debian?: boolean } = {}) {
  const calls: string[] = [];
  const bodies: Record<string, unknown> = {};
  let monthly = 24;
  let server: 'none' | 'created' | 'deleted' = 'none';
  let failing = false;
  let losing = false;
  const keys = [...(options.keys ?? [])];
  const real = vultr(async (url, init) => {
    const { pathname, searchParams } = new URL(String(url));
    const method = init?.method ?? 'GET';
    const key = `${method} ${pathname}`;
    calls.push(`${key}${searchParams.get('cursor') ? `#${searchParams.get('cursor')}` : ''}`);
    if (init?.body) bodies[key] = JSON.parse(String(init.body));
    const json = (body: unknown, status = 200) => Response.json(body, { status });
    if (failing) return new Response(`{"error":"${VULTR_TOKEN}","status":500}`, { status: 500 });
    const open = ['GET /v2/plans', 'GET /v2/regions', 'GET /v2/os'].includes(key);
    const auth = new Headers(init?.headers).get('authorization');
    if (!open && auth !== `Bearer ${VULTR_TOKEN}`) return json({ error: 'Invalid API token.', status: 401 }, 401);
    const instance = `/v2/instances/${INSTANCE}`;
    switch (key) {
      case 'GET /v2/regions':
        return json({
          regions: [
            { id: 'ewr', city: 'New Jersey', country: 'US', continent: 'North America' },
            { id: 'lax', city: 'Los Angeles', country: 'US', continent: 'North America' },
            { id: 'ord', city: 'Chicago', country: 'US', continent: 'North America' },
          ],
          meta: { total: 3, links: { next: '', prev: '' } },
        });
      case 'GET /v2/plans':
        if (searchParams.get('cursor') !== 'page2')
          return json({
            plans: [
              plan('vc2-1c-1gb', 'vc2', 1, 1024, 5, ['ewr', 'lax', 'ord']),
              plan('vc2-2c-4gb', 'vc2', 2, 4096, monthly, ['ewr', 'lax', 'ord']),
              plan('vc2-4c-8gb', 'vc2', 4, 8192, 48, ['ewr', 'lax']),
            ],
            meta: { total: 6, links: { next: 'page2', prev: '' } },
          });
        return json({
          plans: [
            plan('vhp-2c-4gb-amd', 'vhp', 2, 4096, 28, ['ewr']),
            plan('vcg-a16-2c-8g-2vram', 'vcg', 2, 8192, 21.5, ['ewr']),
            plan('vc2-2c-4gb-sc1', 'vc2', 2, 4096, 30, ['sgp']),
          ],
          meta: { total: 6, links: { next: '', prev: 'page1' } },
        });
      case 'GET /v2/os':
        return json({
          os: [
            { id: 2136, name: 'Debian 12 x64 (bookworm)', arch: 'x64', family: 'debian' },
            { id: 2625, name: 'Debian 13 x64 (trixie)', arch: 'x64', family: 'debian' },
            { id: 2284, name: 'Ubuntu 24.04 LTS x64', arch: 'x64', family: 'ubuntu' },
          ].filter((o) => options.debian !== false || o.family !== 'debian'),
          meta: { total: 3, links: { next: '', prev: '' } },
        });
      case 'GET /v2/ssh-keys':
        return json({ ssh_keys: keys, meta: { total: keys.length, links: { next: '', prev: '' } } });
      case 'POST /v2/ssh-keys': {
        const { ssh_key } = bodies[key] as { ssh_key: string };
        keys.push({ id: KEY_ID, ssh_key });
        return json({ ssh_key: { id: KEY_ID, name: 'cardea', ssh_key } }, 201);
      }
      case 'POST /v2/instances':
        server = 'created';
        if (losing) {
          losing = false;
          throw new Error('The connection timed out.');
        }
        return json(
          { instance: { id: INSTANCE, status: 'pending', power_status: 'running', main_ip: '0.0.0.0' } },
          202,
        );
      case `GET ${instance}`:
        if (server !== 'created') return json({ error: 'Invalid instance-id.', status: 404 }, 404);
        return json({
          instance: { id: INSTANCE, status: 'active', power_status: 'running', main_ip: '203.0.113.7' },
        });
      case `DELETE ${instance}`:
        server = 'deleted';
        return new Response(null, { status: 204 });
      default:
        return json({ error: key, status: 404 }, 404);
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
    service: INSTANCE,
    keyId: KEY_ID,
    operatorKey: OPERATOR_KEY,
    /** Vultr changes the monthly price of vc2-2c-4gb. */
    drift: (next = 26) => {
      monthly = next;
    },
    /** Every later call answers HTTP 500 with the token echoed in the body. */
    fail: () => {
      failing = true;
    },
    /** The next instance is created but its answer never arrives, as when the request times out. */
    loseCreate: () => {
      losing = true;
    },
    spent: () => server !== 'none',
    released: () => server === 'deleted',
  };
}

function plan(id: string, type: string, vcpu_count: number, ram: number, monthly_cost: number, locations: string[]) {
  return {
    id,
    type,
    vcpu_count,
    ram,
    disk: 80,
    bandwidth: 3072,
    monthly_cost,
    hourly_cost: monthly_cost / 672,
    locations,
  };
}
