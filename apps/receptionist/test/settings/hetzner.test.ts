import { Secret } from '@cardea/conversation';
import { expect, it } from 'vitest';
import { HETZNER, hetzner } from '../../src/adapters/host/hetzner.js';
import { ACCOUNT_KEY, alphaAnswers, request } from '../wizard/setup-support.js';
import { whereHome } from './where-harness.js';

function fake() {
  const calls: string[] = [];
  const price = (location: string, gross: string) => ({ location, price_monthly: { gross } });
  const pricing = {
    currency: 'USD',
    server_types: [{ name: 'sample', prices: [price('ash', '6.5000'), price('hil', '7.0000')] }],
    primary_ips: [{ type: 'ipv4', prices: [price('ash', '0.5000'), price('hil', '0.7500')] }],
  };
  const host = hetzner(async (url, init) => {
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sample-access');
    expect(init?.redirect).toBe('error');
    const call = `${init?.method} ${String(url).replace('https://api.hetzner.cloud/v1', '')}`;
    calls.push(call);
    if (call === 'GET /pricing') return Response.json({ pricing });
    if (call === 'POST /servers') {
      expect(JSON.parse(String(init?.body))).toMatchObject({
        server_type: 'sample',
        location: 'ash',
        ssh_keys: [99],
        public_net: { enable_ipv4: true, enable_ipv6: false },
      });
      return Response.json({ server: { id: 42 }, root_password: 'never-expose' });
    }
    if (call === 'GET /servers/42') return Response.json({ server: { id: 42, status: 'running' } });
    if (call === 'DELETE /servers/42') return Response.json({ action: { status: 'running' } });
    throw new Error(call);
  });
  return { host, pricing, calls };
}

const token = Secret.of('sample-access');
it('host conformance with Hetzner through the terminal', async () => {
  const { host, calls } = fake();
  const h = whereHome({
    deps: { hetzner: host },
    askSecret: async (field) => (field.name === 'hetznerToken' ? token : undefined),
  });
  await h.services.initInstance(
    h.home,
    request(alphaAnswers('studio'), { [ACCOUNT_KEY]: Secret.of('sample-account') }),
  );
  const provider = ['--provider', HETZNER, '--json'];
  const quotes = await h.cli(['host', 'quote', ...provider]);
  expect(quotes.out).toContain('7.75');
  expect(quotes.out).not.toContain('sample-access');
  const rent = [
    'host',
    'rent',
    'studio',
    ...provider,
    '--region',
    'ash',
    '--plan',
    'sample',
    '--monthly-usd',
    '7.00',
    '--ssh-key',
    '99',
  ];
  expect((await h.cli([...rent, '--yes'])).code).not.toBe(0);
  expect(calls).toEqual(['GET /pricing']);
  const result = await h.cli(rent);
  expect(result.err).toBe('');
  expect(result.out).toContain('Hetzner server 42');
  expect(result.out).not.toMatch(/never-expose|sample-access/);
  expect((await h.cli(['host', 'inspect', '42', ...provider])).out).toContain('running');
  const release = ['host', 'release', '42', ...provider];
  expect((await h.cli([...release, '--yes'])).code).not.toBe(0);
  expect((await h.cli(release)).out).toContain('requested');
  expect(calls).toEqual(['GET /pricing', 'GET /pricing', 'POST /servers', 'GET /servers/42', 'DELETE /servers/42']);
});
it('fails closed on changed rates, currencies and malformed IDs', async () => {
  const { host, pricing, calls } = fake();
  const offer = await host.quote('ash', token, 'sample');
  for (const ip of pricing.primary_ips) for (const rate of ip.prices) rate.price_monthly.gross = '1.50';
  await expect(host.rent({ ...offer, sshKey: '99' }, token)).rejects.toThrow('Offer changed');
  pricing.currency = 'EUR';
  await expect(host.list(token)).rejects.toThrow();
  await expect(host.release('../42', token)).rejects.toThrow();
  expect(calls).toEqual(['GET /pricing', 'GET /pricing', 'GET /pricing']);
});
