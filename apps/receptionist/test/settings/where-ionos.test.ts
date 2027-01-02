// PANT-3029: renting an IONOS Cloud Cube from the terminal. Setup only points to the terminal, the
// quote lists every Cube and location with the token typed there, and a rental, inspection and release
// each need terminal approval. The IONOS API is a fake (test/support/fake-ionos.ts).
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { fakeIonos, IONOS_TOKEN } from '../support/fake-ionos.js';
import { ACCOUNT_KEY, alphaAnswers, request } from '../wizard/setup-support.js';
import { whereHome } from './where-harness.js';

const IONOS = ['--provider', 'host.ionos'];
// The operator's own SSH public key, handed over with the order (D265): Cardea looks for none.
const KEY = ['--public-key', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTests operator@laptop'];

describe('PANT-3029 IONOS rental', () => {
  it('setup points to the terminal and rents nothing', async () => {
    const ionos = fakeIonos();
    const h = whereHome({ deps: { ionos: ionos.host } });
    const made = await h.services.initInstance(
      h.home,
      request(
        {
          ...alphaAnswers('studio'),
          'where.skip': false,
          'where.place': 'rent-server',
          'where.provider': 'host.ionos',
        },
        { [ACCOUNT_KEY]: Secret.of('test-account-key') },
      ),
    );
    const notes = made.ok ? made.where?.join(' ') : made.reason;
    expect(notes).toContain('cardea host quote --provider host.ionos');
    expect(ionos.calls).toEqual([]);
  });

  it('quotes, rents, inspects and releases with the token typed at the terminal', async () => {
    const ionos = fakeIonos();
    const asked: string[] = [];
    const h = whereHome({
      deps: { ionos: ionos.host },
      askSecret: async (field) => {
        asked.push(field.name);
        return Secret.of(IONOS_TOKEN);
      },
    });
    const made = await h.services.initInstance(
      h.home,
      request(alphaAnswers('studio'), { [ACCOUNT_KEY]: Secret.of('test-account-key') }),
    );
    expect(made).toMatchObject({ ok: true });

    const quoted = await h.cli(['host', 'quote', ...IONOS, '--json']);
    expect(quoted.code).toBe(0);
    const { offers } = JSON.parse(quoted.out) as { offers: { plan: string; region: string; monthlyUsd: string }[] };
    expect(offers).toContainEqual({
      provider: 'host.ionos',
      plan: 'Basic Cube S',
      region: 'us/las',
      monthlyUsd: '20.00',
    });
    expect(ionos.spent()).toBe(false);

    const rent = ['host', 'rent', 'studio', ...IONOS, ...KEY, '--region', 'us/las', '--plan', 'Basic Cube S'];
    expect((await h.cli([...rent, '--monthly-usd', '20.00', '--yes'])).code).not.toBe(0);
    expect((await h.cli([...rent, '--monthly-usd', '19.00'])).code).not.toBe(0);
    expect(ionos.spent()).toBe(false);
    const rented = await h.cli([...rent, '--monthly-usd', '20.00', '--json']);
    expect(rented.err).toBe('');
    expect(rented.out).not.toContain(IONOS_TOKEN);
    expect(JSON.parse(rented.out.slice(rented.out.indexOf('\n{') + 1))).toMatchObject({
      order: ionos.contract,
      service: ionos.service,
      installed: false,
    });

    expect((await h.cli(['host', 'inspect', ionos.service, ...IONOS, '--json'])).out).toContain('running');
    expect((await h.cli(['host', 'release', ionos.service, ...IONOS, '--json'])).out).toContain('confirmed');
    expect(ionos.released()).toBe(true);
    expect(new Set(asked)).toEqual(new Set(['ionosToken']));
  });
});
