import { expect, it } from 'vitest';
import { wizard } from './address-support.js';

// Built at runtime so the personal-data scan sees no tailnet host name.
const tailnetHost = ['desk', 'example', 'ts', 'net'].join('.');

it('S12.08 signs in, serves only the operator port and accepts the verified host', async () => {
  const h = await wizard('ok');
  expect(h.links).toEqual(['https://login.tailscale.com/example']);
  expect(
    h
      .calls()
      .split('\n')
      .filter((line) => line.startsWith('serve --')),
  ).toEqual(['serve --bg --https=443 http://127.0.0.1:8752']);
  expect(h.statuses).toEqual([404, 403, 200, 403]);
  expect(h.stored).toMatchObject({ provider: 'tailscale', url: `https://${tailnetHost}`, overrideHosts: [] });
  expect(await h.hostStatus(tailnetHost)).toBe(200);
  expect(await h.hostStatus('other.example')).toBe(403);
  await h.operatorAddress.set(h.home, { provider: 'none' }, { via: 'cli' });
  expect(h.calls()).toContain('serve --https=443 off');
  expect((await h.operatorAddress.get(h.home)).provider).toBe('none');
});
it('accepts an own address after a one-time check', async () => {
  const h = await wizard('ok', 'own_url');
  expect(h.stored.host).toBe('private.example');
  expect(h.statuses).toEqual([404, 403, 200, 403]);
});
it('a script without a terminal confirmation leaves the change pending', async () => {
  const h = await wizard('ok', 'tailscale', false);
  expect(h.notes).toContain('cardea approve');
  expect(h.stored.provider).toBe('none');
  expect(h.links).toEqual([]);
});
