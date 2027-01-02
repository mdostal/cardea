// PANT-3033: renting a DigitalOcean Droplet from the terminal. Setup only points to the terminal, and the
// quote, rental, inspection and release each take the API token typed at the terminal; renting, inspecting
// and releasing also need terminal approval. The DigitalOcean API is a fake (test/support/fake-digitalocean.ts).

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { DO_TOKEN, fakeDigitalOcean } from '../support/fake-digitalocean.js';
import { ACCOUNT_KEY, alphaAnswers, request } from '../wizard/setup-support.js';
import { whereHome } from './where-harness.js';

const DO = ['--provider', 'host.digitalocean'];
// The operator's own SSH public key, handed over with the order (D265): Cardea looks for none.
const KEY = ['--public-key', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTests operator@laptop'];

describe('PANT-3033 DigitalOcean rental', () => {
  it('setup points to the terminal and rents nothing', async () => {
    const digitalocean = fakeDigitalOcean();
    const h = whereHome({ deps: { digitalocean: digitalocean.host } });
    const made = await h.services.initInstance(
      h.home,
      request(
        {
          ...alphaAnswers('studio'),
          'where.skip': false,
          'where.place': 'rent-server',
          'where.provider': 'host.digitalocean',
        },
        { [ACCOUNT_KEY]: Secret.of('test-account-key') },
      ),
    );
    const notes = made.ok ? made.where?.join(' ') : made.reason;
    expect(notes).toContain('cardea host quote --provider host.digitalocean');
    expect(digitalocean.calls).toEqual([]);
  });

  it('quotes, rents, inspects and releases with the token typed at the terminal', async () => {
    const digitalocean = fakeDigitalOcean();
    const asked: string[] = [];
    const h = whereHome({
      deps: { digitalocean: digitalocean.host },
      askSecret: async (field) => {
        asked.push(field.name);
        return Secret.of(DO_TOKEN);
      },
    });
    const made = await h.services.initInstance(
      h.home,
      request(alphaAnswers('studio'), { [ACCOUNT_KEY]: Secret.of('test-account-key') }),
    );
    expect(made).toMatchObject({ ok: true });

    const quoted = await h.cli(['host', 'quote', ...DO, '--json']);
    expect(quoted.code).toBe(0);
    expect(quoted.out).not.toContain(DO_TOKEN);
    const { offers } = JSON.parse(quoted.out) as { offers: unknown[] };
    expect(offers).toContainEqual({
      provider: 'host.digitalocean',
      plan: 's-2vcpu-4gb',
      region: 'nyc3',
      monthlyUsd: '24.00',
    });
    expect(asked).toEqual(['digitaloceanToken']);
    expect(digitalocean.spent()).toBe(false);

    const rent = ['host', 'rent', 'studio', ...DO, ...KEY, '--region', 'nyc3', '--plan', 's-2vcpu-4gb'];
    expect((await h.cli([...rent, '--monthly-usd', '24.00', '--yes'])).code).not.toBe(0);
    expect((await h.cli([...rent, '--monthly-usd', '23.00'])).code).not.toBe(0);
    expect(digitalocean.spent()).toBe(false);
    const rented = await h.cli([...rent, '--monthly-usd', '24.00', '--json']);
    expect(rented.err).toBe('');
    expect(rented.out).not.toContain(DO_TOKEN);
    expect(JSON.parse(rented.out.slice(rented.out.indexOf('\n{') + 1))).toMatchObject({
      service: digitalocean.service,
      installed: false,
    });

    expect((await h.cli(['host', 'inspect', digitalocean.service, ...DO, '--json'])).out).toContain('active');
    expect((await h.cli(['host', 'release', digitalocean.service, ...DO, '--json'])).out).toContain('confirmed');
    expect(digitalocean.released()).toBe(true);
    expect(new Set(asked)).toEqual(new Set(['digitaloceanToken']));
  });

  it('rents only with the public key the operator gave, from a file or pasted, and looks for none (D265)', async () => {
    const digitalocean = fakeDigitalOcean();
    const h = whereHome({ deps: { digitalocean: digitalocean.host }, askSecret: async () => Secret.of(DO_TOKEN) });
    const made = await h.services.initInstance(
      h.home,
      request(alphaAnswers('studio'), { [ACCOUNT_KEY]: Secret.of('test-account-key') }),
    );
    expect(made).toMatchObject({ ok: true });
    const rent = [
      'host',
      'rent',
      'studio',
      ...DO,
      '--region',
      'nyc3',
      '--plan',
      's-2vcpu-4gb',
      '--monthly-usd',
      '24.00',
    ];

    // No key given: nothing is bought, and the answer says how to give one.
    const none = await h.cli(rent);
    expect(none.code).not.toBe(0);
    expect(none.err).toContain('--public-key-file <file>');
    // Text that is not one Ed25519 public key line is refused before anything is sent.
    const other = await h.cli([...rent, '--public-key', 'ssh-rsa AAAAB3Nza operator@laptop']);
    expect(other.code).not.toBe(0);
    expect(digitalocean.spent()).toBe(false);
    expect(digitalocean.calls.filter((call) => call.startsWith('POST'))).toEqual([]);

    // The named file's line is the key the provider receives.
    const mine = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGivenInAFileByTheOperator me@desk';
    const file = join(h.home, 'mine.pub');
    writeFileSync(file, `${mine}\n`);
    const rented = await h.cli([...rent, '--public-key-file', file, '--json']);
    expect(rented.err).toBe('');
    expect(rented.code).toBe(0);
    expect(digitalocean.bodies['POST /v2/account/keys']).toMatchObject({ public_key: mine });
  });
});
