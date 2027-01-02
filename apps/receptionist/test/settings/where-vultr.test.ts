// PANT-3032: renting a Vultr instance from the terminal. Setup only points to the terminal, the quote
// lists every plan and region without a key, and a rental, inspection and release each need terminal
// approval with the API key typed there. The Vultr API is a fake (test/support/fake-vultr.ts).
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { fakeVultr, VULTR_TOKEN } from '../support/fake-vultr.js';
import { ACCOUNT_KEY, alphaAnswers, request } from '../wizard/setup-support.js';
import { whereHome } from './where-harness.js';

const VULTR = ['--provider', 'host.vultr'];
// The operator's own SSH public key, handed over with the order (D265): Cardea looks for none.
const KEY = ['--public-key', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTests operator@laptop'];

describe('PANT-3032 Vultr rental', () => {
  it('setup points to the terminal and rents nothing', async () => {
    const vultr = fakeVultr();
    const h = whereHome({ deps: { vultr: vultr.host } });
    const made = await h.services.initInstance(
      h.home,
      request(
        {
          ...alphaAnswers('studio'),
          'where.skip': false,
          'where.place': 'rent-server',
          'where.provider': 'host.vultr',
        },
        { [ACCOUNT_KEY]: Secret.of('test-account-key') },
      ),
    );
    const notes = made.ok ? made.where?.join(' ') : made.reason;
    expect(notes).toContain('cardea host quote --provider host.vultr');
    expect(vultr.calls).toEqual([]);
  });

  it('quotes without a key, then rents, inspects and releases with the key typed at the terminal', async () => {
    const vultr = fakeVultr();
    const asked: string[] = [];
    const h = whereHome({
      deps: { vultr: vultr.host },
      askSecret: async (field) => {
        asked.push(field.name);
        return Secret.of(VULTR_TOKEN);
      },
    });
    const made = await h.services.initInstance(
      h.home,
      request(alphaAnswers('studio'), { [ACCOUNT_KEY]: Secret.of('test-account-key') }),
    );
    expect(made).toMatchObject({ ok: true });

    const quoted = await h.cli(['host', 'quote', ...VULTR, '--json']);
    expect(quoted.code).toBe(0);
    const { offers } = JSON.parse(quoted.out) as { offers: unknown[] };
    expect(offers).toContainEqual({ provider: 'host.vultr', plan: 'vc2-2c-4gb', region: 'ewr', monthlyUsd: '24.00' });
    expect(asked).toEqual([]);
    expect(vultr.spent()).toBe(false);

    const rent = ['host', 'rent', 'studio', ...VULTR, ...KEY, '--region', 'ewr', '--plan', 'vc2-2c-4gb'];
    expect((await h.cli([...rent, '--monthly-usd', '24.00', '--yes'])).code).not.toBe(0);
    expect((await h.cli([...rent, '--monthly-usd', '23.00'])).code).not.toBe(0);
    expect(vultr.spent()).toBe(false);
    const rented = await h.cli([...rent, '--monthly-usd', '24.00', '--json']);
    expect(rented.err).toBe('');
    expect(rented.out).not.toContain(VULTR_TOKEN);
    expect(JSON.parse(rented.out.slice(rented.out.indexOf('\n{') + 1))).toMatchObject({
      service: vultr.service,
      installed: false,
    });

    expect((await h.cli(['host', 'inspect', vultr.service, ...VULTR, '--json'])).out).toContain('running');
    expect((await h.cli(['host', 'release', vultr.service, ...VULTR, '--json'])).out).toContain('confirmed');
    expect(vultr.released()).toBe(true);
    expect(new Set(asked)).toEqual(new Set(['vultrApiKey']));
  });

  it('names each order, shows the name when the answer is lost and warns before renting again (PANT-3323)', async () => {
    const vultr = fakeVultr();
    const h = whereHome({ deps: { vultr: vultr.host }, askSecret: async () => Secret.of(VULTR_TOKEN) });
    const made = await h.services.initInstance(
      h.home,
      request(alphaAnswers('studio'), { [ACCOUNT_KEY]: Secret.of('test-account-key') }),
    );
    expect(made).toMatchObject({ ok: true });
    const rent = ['host', 'rent', 'studio', ...VULTR, ...KEY, '--region', 'ewr', '--plan', 'vc2-2c-4gb', '--json'];
    const warning = 'an earlier order has an unknown outcome';

    // A refused offer buys nothing and leaves no order to look for.
    expect((await h.cli([...rent, '--monthly-usd', '23.00'])).code).not.toBe(0);
    vultr.loseCreate();
    const lost = await h.cli([...rent, '--monthly-usd', '24.00']);
    expect(lost.code).not.toBe(0);
    expect(vultr.spent()).toBe(true);
    const { label } = vultr.bodies['POST /v2/instances'] as { label: string };
    expect(label).toMatch(/^cardea-studio-[0-9a-f]{8}$/);
    expect(vultr.bodies['POST /v2/instances']).toMatchObject({ hostname: label });
    expect(lost.err).toContain(`Look for a Vultr instance named ${label} before renting again.`);
    expect(h.questions.join('\n')).not.toContain(warning);

    const again = await h.cli([...rent, '--monthly-usd', '24.00']);
    expect(h.questions.at(-1)).toContain(`${warning}: ${label} (host.vultr ewr vc2-2c-4gb)`);
    expect(again.code).toBe(0);
    expect((vultr.bodies['POST /v2/instances'] as { label: string }).label).not.toBe(label);
  });
});
