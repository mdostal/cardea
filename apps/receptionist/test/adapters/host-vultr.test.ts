// PANT-3032: what host.vultr sends to Vultr. The shared behaviour is in the host conformance suite.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { VULTR } from '../../src/adapters/host/vultr.js';
import { ADAPTERS } from '../../src/adapters/index.js';
import { plannedAdapter } from '../../src/adapters/planned.js';
import { fakeVultr, VULTR_TOKEN } from '../support/fake-vultr.js';

const token = Secret.of(VULTR_TOKEN);

describe('host.vultr', () => {
  it('is built, not planned', () => {
    expect(ADAPTERS.some((a) => a.id === VULTR && a.capability === 'host')).toBe(true);
    expect(plannedAdapter(VULTR)).toBeUndefined();
  });

  it('quotes the cheapest plan with two CPUs and 4 GB at its monthly price, without a token', async () => {
    const fake = fakeVultr();
    expect(await fake.host.quote('ewr')).toEqual({
      provider: VULTR,
      plan: 'vc2-2c-4gb',
      region: 'ewr',
      monthlyUsd: '24.00',
    });
    expect((await fake.host.quote('ewr', undefined, 'vhp-2c-4gb-amd')).monthlyUsd).toBe('28.00');
    await expect(fake.host.quote('ord', undefined, 'vhp-2c-4gb-amd')).rejects.toThrow('no matching plan');
    expect(fake.calls.every((call) => !call.startsWith('POST'))).toBe(true);
  });

  it('lists every qualifying plan in every region it is sold in, across pages, without GPU plans', async () => {
    const fake = fakeVultr();
    const offers = await fake.host.list?.();
    expect(offers?.map((o) => `${o.plan} ${o.region} ${o.monthlyUsd}`).sort()).toEqual([
      'vc2-2c-4gb ewr 24.00',
      'vc2-2c-4gb lax 24.00',
      'vc2-2c-4gb ord 24.00',
      'vc2-4c-8gb ewr 48.00',
      'vc2-4c-8gb lax 48.00',
      'vhp-2c-4gb-amd ewr 28.00',
    ]);
    expect(fake.calls).toContain('GET /v2/plans#page2');
  });

  it('rents the newest Debian with the operator key registered once', async () => {
    const fake = fakeVultr();
    const rented = await fake.host.rent(await fake.host.quote('ewr'), token);
    expect(rented).toEqual({ order: 0, service: fake.service });
    expect(fake.bodies['POST /v2/ssh-keys']).toEqual({ name: 'cardea', ssh_key: fake.operatorKey });
    expect(fake.bodies['POST /v2/instances']).toEqual({
      region: 'ewr',
      plan: 'vc2-2c-4gb',
      os_id: 2625,
      label: 'cardea-ewr',
      hostname: 'cardea-ewr',
      sshkey_id: [fake.keyId],
      backups: 'disabled',
      enable_ipv6: true,
    });
  });

  it('reuses a key already at Vultr', async () => {
    const id = '0f0f0f0f-0000-4000-8000-000000000001';
    const fake = fakeVultr({
      keys: [{ id, ssh_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTests other-name' }],
    });
    await fake.host.rent(await fake.host.quote('ewr'), token);
    expect(fake.calls).not.toContain('POST /v2/ssh-keys');
    expect(fake.bodies['POST /v2/instances']).toMatchObject({ sshkey_id: [id] });
  });

  it('buys nothing without an Ed25519 public key or without a Debian image', async () => {
    const noKey = fakeVultr({ key: 'ssh-rsa AAAAB3Nza operator@laptop' });
    await expect(noKey.host.rent(await noKey.host.quote('ewr'), token)).rejects.toThrow('Ed25519');
    expect(noKey.spent()).toBe(false);
    const noImage = fakeVultr({ debian: false });
    await expect(noImage.host.rent(await noImage.host.quote('ewr'), token)).rejects.toThrow('Debian');
    expect(noImage.spent()).toBe(false);
    expect(noImage.calls).not.toContain('POST /v2/ssh-keys');
  });

  it('release deletes the instance at once', async () => {
    const fake = fakeVultr();
    expect(await fake.host.release(fake.service, token)).toBe('confirmed');
    expect(fake.calls).toContain(`DELETE /v2/instances/${fake.service}`);
  });
});
