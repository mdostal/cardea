// PANT-3033: what host.digitalocean sends to DigitalOcean. The shared behaviour is in the host conformance suite.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { DIGITALOCEAN } from '../../src/adapters/host/digitalocean.js';
import { ADAPTERS } from '../../src/adapters/index.js';
import { plannedAdapter } from '../../src/adapters/planned.js';
import { DO_TOKEN, fakeDigitalOcean } from '../support/fake-digitalocean.js';

const token = Secret.of(DO_TOKEN);

describe('host.digitalocean', () => {
  it('is built, not planned', () => {
    expect(ADAPTERS.some((a) => a.id === DIGITALOCEAN && a.capability === 'host')).toBe(true);
    expect(plannedAdapter(DIGITALOCEAN)).toBeUndefined();
  });

  it('quotes the cheapest size with two CPUs and 4 GB at its monthly price, with the token', async () => {
    const fake = fakeDigitalOcean();
    expect(await fake.host.quote('nyc3', token)).toEqual({
      provider: DIGITALOCEAN,
      plan: 's-2vcpu-4gb',
      region: 'nyc3',
      monthlyUsd: '24.00',
    });
    expect((await fake.host.quote('nyc3', token, 's-4vcpu-8gb')).monthlyUsd).toBe('48.00');
    await expect(fake.host.quote('sfo3', token, 's-4vcpu-8gb')).rejects.toThrow('no matching size');
    expect(fake.calls.every((call) => !call.startsWith('POST'))).toBe(true);
  });

  it('asks for nothing without a token', async () => {
    const fake = fakeDigitalOcean();
    await expect(fake.host.quote('nyc3')).rejects.toThrow('API token');
    expect(fake.calls).toEqual([]);
  });

  it('lists every available size in every available region, across pages, without GPU sizes', async () => {
    const fake = fakeDigitalOcean();
    const offers = await fake.host.list?.(token);
    expect(offers?.map((o) => `${o.plan} ${o.region} ${o.monthlyUsd}`).sort()).toEqual([
      'c-2 sfo3 42.00',
      's-2vcpu-4gb nyc3 24.00',
      's-2vcpu-4gb sfo3 24.00',
      's-4vcpu-8gb nyc3 48.00',
    ]);
    expect(fake.calls).toContain('GET /v2/sizes#2');
  });

  it('rents the newest Debian with the operator key registered once', async () => {
    const fake = fakeDigitalOcean();
    const rented = await fake.host.rent(await fake.host.quote('nyc3', token), token);
    expect(rented).toEqual({ order: 0, service: fake.service });
    expect(fake.bodies['POST /v2/account/keys']).toEqual({ name: 'cardea', public_key: fake.operatorKey });
    expect(fake.bodies['POST /v2/droplets']).toEqual({
      name: 'cardea-nyc3',
      region: 'nyc3',
      size: 's-2vcpu-4gb',
      image: 'debian-13-x64',
      ssh_keys: [fake.keyId],
      backups: false,
      ipv6: true,
      tags: ['cardea'],
    });
  });

  it('reuses a key already at DigitalOcean', async () => {
    const fake = fakeDigitalOcean({
      keys: [{ id: 77, public_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTests other-name' }],
    });
    await fake.host.rent(await fake.host.quote('nyc3', token), token);
    expect(fake.calls).not.toContain('POST /v2/account/keys');
    expect(fake.bodies['POST /v2/droplets']).toMatchObject({ ssh_keys: [77] });
  });

  it('buys nothing without an Ed25519 public key or without a Debian image', async () => {
    const noKey = fakeDigitalOcean({ key: 'ssh-rsa AAAAB3Nza operator@laptop' });
    await expect(noKey.host.rent(await noKey.host.quote('nyc3', token), token)).rejects.toThrow('Ed25519');
    expect(noKey.spent()).toBe(false);
    const noImage = fakeDigitalOcean({ debian: false });
    await expect(noImage.host.rent(await noImage.host.quote('nyc3', token), token)).rejects.toThrow('Debian');
    expect(noImage.spent()).toBe(false);
    expect(noImage.calls).not.toContain('POST /v2/account/keys');
  });

  it('inspect reads the Droplet status and release deletes it at once', async () => {
    const fake = fakeDigitalOcean();
    await fake.host.rent(await fake.host.quote('nyc3', token), token);
    expect(await fake.host.inspect(fake.service, token)).toEqual({ service: fake.service, state: 'active' });
    expect(await fake.host.release(fake.service, token)).toBe('confirmed');
    expect(fake.calls).toContain(`DELETE /v2/droplets/${fake.service}`);
  });
});
