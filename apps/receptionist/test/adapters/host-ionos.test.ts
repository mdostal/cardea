// PANT-3029: what host.ionos sends to IONOS Cloud. The shared behaviour is in the host conformance suite.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { IONOS } from '../../src/adapters/host/ionos.js';
import { plannedAdapter } from '../../src/adapters/planned.js';
import { fakeIonos, IONOS_TOKEN } from '../support/fake-ionos.js';

const token = Secret.of(IONOS_TOKEN);

describe('host.ionos', () => {
  it('is built, not planned', () => {
    expect(ADAPTERS.some((a) => a.id === IONOS && a.capability === 'host')).toBe(true);
    expect(plannedAdapter(IONOS)).toBeUndefined();
  });

  it('quotes the cheapest Cube with two cores and 4 GB, hourly price times 730 hours', async () => {
    const { host } = fakeIonos();
    expect(await host.quote('us/las', token)).toEqual({
      provider: IONOS,
      plan: 'Basic Cube S',
      region: 'us/las',
      monthlyUsd: '20.00',
    });
    expect((await host.quote('us/las', token, 'Basic Cube M')).monthlyUsd).toBe('40.00');
    await expect(host.quote('us/las')).rejects.toThrow('token');
  });

  it('lists every qualifying Cube in every location the token can use', async () => {
    const offers = await fakeIonos().host.list?.(token);
    expect(offers?.map((o) => `${o.plan} ${o.region}`).sort()).toEqual([
      'Basic Cube M de/fra',
      'Basic Cube M us/ewr',
      'Basic Cube M us/las',
      'Basic Cube S de/fra',
      'Basic Cube S us/ewr',
      'Basic Cube S us/las',
    ]);
  });

  it('rents a Cube with Debian, the operator key and a public LAN in its own data center', async () => {
    const fake = fakeIonos();
    const rented = await fake.host.rent(await fake.host.quote('us/las', token), token);
    expect(rented).toEqual({ order: fake.contract, service: fake.service });
    const dc = `/cloudapi/v6/datacenters/${fake.service}`;
    expect(fake.bodies['POST /cloudapi/v6/datacenters']).toEqual({
      properties: { name: 'cardea-us-las', location: 'us/las' },
    });
    expect(fake.bodies[`POST ${dc}/lans`]).toEqual({ properties: { name: 'public', public: true } });
    expect(fake.bodies[`POST ${dc}/servers`]).toEqual({
      properties: { name: 'cardea-us-las', type: 'CUBE', templateUuid: '1c7a1c4e-0000-4000-8000-000000000002' },
      entities: {
        volumes: {
          items: [
            {
              properties: {
                name: 'system',
                type: 'DAS',
                image: '9f1e4f0a-0000-4000-8000-0000000000aa',
                sshKeys: ['ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTests operator@laptop'],
              },
            },
          ],
        },
        nics: { items: [{ properties: { name: 'public', lan: 1, dhcp: true } }] },
      },
    });
    // The LAN and the server are created only after the data center reports AVAILABLE.
    expect(fake.calls.indexOf(`POST ${dc}/lans`)).toBeGreaterThan(fake.calls.lastIndexOf(`GET ${dc}`));
  });

  it('buys nothing without an Ed25519 public key or without a Debian image in the location', async () => {
    const noKey = fakeIonos({ key: 'ssh-rsa AAAAB3Nza operator@laptop' });
    await expect(noKey.host.rent(await noKey.host.quote('us/las', token), token)).rejects.toThrow('Ed25519');
    expect(noKey.spent()).toBe(false);
    const noImage = fakeIonos();
    await expect(noImage.host.rent(await noImage.host.quote('us/ewr', token), token)).rejects.toThrow('Debian');
    expect(noImage.spent()).toBe(false);
  });

  it('release deletes the whole data center at once', async () => {
    const fake = fakeIonos();
    expect(await fake.host.release(fake.service, token)).toBe('confirmed');
    expect(fake.calls).toContain(`DELETE /cloudapi/v6/datacenters/${fake.service}`);
  });
});
