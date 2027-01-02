// A fake IONOS Cloud API v6 and Billing API: one contract, two US locations, three Cube templates
// and their hourly meters. Data centers become AVAILABLE on the second read, as the real one does later.
import { ionos } from '../../src/adapters/host/ionos.js';
import type { HostAdapter } from '../../src/contracts/host.js';

export const IONOS_TOKEN = 'sample-ionos-token';
const CONTRACT = 31000000;
const DC = '0b6c1a7e-6d2c-4a4f-9a35-3f1f3c1d2e01';
const TEMPLATE = { m: '1c7a1c4e-0000-4000-8000-000000000001', s: '1c7a1c4e-0000-4000-8000-000000000002' };
const IMAGE = '9f1e4f0a-0000-4000-8000-0000000000aa';

export function fakeIonos(options: { key?: string } = {}) {
  const calls: string[] = [];
  const bodies: Record<string, unknown> = {};
  let hourly = '0.0274';
  let reads = 0;
  let datacenter: 'none' | 'created' | 'deleted' = 'none';
  let failing = false;
  const real = ionos(
    async (url, init) => {
      const { pathname, search } = new URL(String(url));
      const key = `${init?.method ?? 'GET'} ${pathname}${search}`;
      calls.push(key);
      if (init?.body) bodies[key] = JSON.parse(String(init.body));
      if (new Headers(init?.headers).get('authorization') !== `Bearer ${IONOS_TOKEN}`)
        return new Response('{"messages":[{"message":"Unauthorized"}]}', { status: 401 });
      if (failing) return new Response(`{"echo":"${IONOS_TOKEN}"}`, { status: 500 });
      const json = (body: unknown, status = 200) => Response.json(body, { status });
      const dc = `/cloudapi/v6/datacenters/${DC}`;
      switch (key) {
        case 'GET /cloudapi/v6/contracts':
          return json({ items: [{ type: 'contract', properties: { contractNumber: CONTRACT, status: 'BILLABLE' } }] });
        case 'GET /cloudapi/v6/locations':
          return json({ items: [{ id: 'us/las' }, { id: 'us/ewr' }, { id: 'de/fra' }] });
        case 'GET /cloudapi/v6/templates?depth=1':
          return json({
            items: [
              {
                id: '1c7a1c4e-0000-4000-8000-000000000000',
                properties: { name: 'Basic Cube XS', cores: 1, ram: 1024 },
              },
              { id: TEMPLATE.m, properties: { name: 'Basic Cube M', cores: 4, ram: 8192 } },
              { id: TEMPLATE.s, properties: { name: 'Basic Cube S', cores: 2, ram: 4096 } },
            ],
          });
        case `GET /billing/${CONTRACT}/products`:
          return json({
            metadata: { contractId: String(CONTRACT) },
            products: [
              {
                meterId: 'CUBES1100',
                meterDesc: 'Basic Cube S',
                unit: 'hours',
                type: 'consumption',
                unitCost: { quantity: hourly, unit: 'USD' },
              },
              {
                meterId: 'CUBES1200',
                meterDesc: 'Basic Cube M',
                unit: 'hours',
                type: 'consumption',
                unitCost: { quantity: '0.0548', unit: 'USD' },
              },
              {
                meterId: 'CUBES1000',
                meterDesc: 'Basic Cube XS',
                unit: 'hours',
                type: 'consumption',
                unitCost: { quantity: '0.0137', unit: 'USD' },
              },
            ],
          });
        case 'GET /cloudapi/v6/images?depth=1':
          return json({
            items: [
              {
                id: IMAGE,
                properties: { location: 'us/las', imageType: 'HDD', public: true, imageAliases: ['debian:latest'] },
              },
            ],
          });
        case 'POST /cloudapi/v6/datacenters':
          datacenter = 'created';
          return json({ id: DC }, 202);
        case `GET ${dc}`:
        case `GET ${dc}/lans/1`:
          return json({ metadata: { state: reads++ % 2 ? 'AVAILABLE' : 'BUSY' } });
        case `POST ${dc}/lans`:
          return json({ id: '1' }, 202);
        case `POST ${dc}/servers`:
          return json({ id: 'b3d1e0f2-0000-4000-8000-0000000000bb' }, 202);
        case `GET ${dc}/servers?depth=1`:
          if (datacenter !== 'created') return json({}, 404);
          return json({ items: [{ properties: { vmState: 'RUNNING' } }] });
        case `DELETE ${dc}`:
          datacenter = 'deleted';
          return new Response(null, { status: 202 });
        default:
          return json({ messages: [{ message: key }] }, 404);
      }
    },
    { pause: async () => {} },
  );
  // The operator hands the key over with the order (D265); these tests give the fake's, unless the offer has one.
  const host: HostAdapter = {
    ...real,
    rent: (offer, token) =>
      real.rent(
        { publicKey: options.key ?? 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTests operator@laptop', ...offer },
        token,
      ),
  };
  return {
    calls,
    bodies,
    host,
    service: DC,
    contract: CONTRACT,
    /** IONOS changes the hourly price of Basic Cube S. */
    drift: (next = '0.0300') => {
      hourly = next;
    },
    /** Every later call answers HTTP 500 with the token echoed in the body. */
    fail: () => {
      failing = true;
    },
    spent: () => datacenter !== 'none',
    released: () => datacenter === 'deleted',
  };
}
