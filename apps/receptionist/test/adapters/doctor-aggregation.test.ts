// Adapter findings in `doctor` (B4.8, B4.16): a check that throws is a warning and the run goes on,
// no check uses the network, and no finding or thrown message shows a secret value.
import dns from 'node:dns';
import net from 'node:net';
import { type AdapterDescriptor, type DoctorFinding, type ResolverChoice, Secret } from '@cardea/conversation';
import { toyAdapter } from '@cardea/conversation/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { secretsLocal } from '../../src/adapters/secrets-local.js';
import { CAPABILITY_IDS } from '../../src/capabilities.js';
import { type AdapterDoctorTarget, adapterFindings, allAdapterFindings } from '../../src/core/doctor.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { adapterCli, homeWith, memoryBackend, writeSecretsEnv } from '../support/adapter-home.js';

// Not shaped like any provider's key, so the repository scan stays clean.
const VALUE = 'placeholder-leaky-value-0003';
const INSTALL_VALUE = 'placeholder-install-value-0004';

const TOY_CAPABILITIES = [...CAPABILITY_IDS, 'toy'];
const chooseToy =
  (adapterId: string) =>
  (_scopeId: string, capability: string): ResolverChoice | null =>
    capability === 'toy' ? { adapterId, settings: {}, revision: 1 } : null;

function target(adapter: AdapterDescriptor<string>, values: Record<string, string> = {}): AdapterDoctorTarget {
  return {
    receptionist: 'studio',
    displayName: 'Example Studio',
    adapter,
    dir: `receptionists/studio/adapters/${adapter.id}`,
    backend: memoryBackend(values),
    env: () => undefined,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('adapter findings in doctor (B4.8, B4.16)', () => {
  it('a throwing check becomes a warning', async () => {
    const home = await homeWith('studio', 'personal');
    const broken = toyAdapter('toy.broken', {
      doctor: async () => {
        throw new Error('the toy service file is unreadable');
      },
    });
    const mechanism = createAdapterMechanism({
      env: {},
      capabilities: TOY_CAPABILITIES,
      adapters: [secretsLocal, broken],
      choose: chooseToy('toy.broken'),
    });

    const findings = await mechanism.doctor(home);
    // The run completes: every receptionist has the warning and the findings of its other adapter.
    for (const receptionist of ['studio', 'personal']) {
      expect(findings.filter((f) => f.receptionist === receptionist)).toEqual([
        { receptionist, adapter: 'secrets.local', level: 'ok', message: 'secrets.local: ready (no PROBE secret set)' },
        {
          receptionist,
          adapter: 'toy.broken',
          level: 'warn',
          message: 'toy.broken: the doctor check could not run: the toy service file is unreadable',
          fix: `Run cardea adapters check ${receptionist} toy again; if it repeats, the adapter has a fault.`,
        },
      ]);
    }
    expect(findings).toHaveLength(4);
    expect(findings.some((f) => f.level === 'fail')).toBe(false);

    // `adapters check` reports the same warning and still exits zero.
    const checked = await adapterCli(home, {
      capabilities: TOY_CAPABILITIES,
      adapters: [secretsLocal, broken],
      choose: chooseToy('toy.broken'),
    }).run('adapters', 'check', 'studio', 'toy', '--json');
    expect(checked.code).toBe(0);
    expect(JSON.parse(checked.out)).toMatchObject({
      adapter: 'toy.broken',
      status: 'warn',
      probe: 'skipped',
      findings: [{ level: 'warn', message: expect.stringContaining('toy.broken: the doctor check could not run') }],
    });

    // A check that throws synchronously, throws a non-error or returns no list is a warning too.
    const odd: [string, AdapterDescriptor<string>['doctor']][] = [
      [
        'sync',
        () => {
          throw new Error('thrown before any promise');
        },
      ],
      ['string', () => Promise.reject('a plain string')],
      ['nothing', (async () => undefined) as unknown as AdapterDescriptor<string>['doctor']],
    ];
    for (const [name, doctor] of odd) {
      const result = await adapterFindings(target(toyAdapter(`toy.${name}`, { doctor })));
      expect(result, name).toHaveLength(1);
      expect(result[0], name).toMatchObject({ receptionist: 'studio', adapter: `toy.${name}`, level: 'warn' });
    }

    // One target's failure never stops the next.
    const all = await allAdapterFindings([target(broken), target(toyAdapter('toy.fine'))]);
    expect(all.map((f) => [f.adapter, f.level])).toEqual([
      ['toy.broken', 'warn'],
      ['toy.fine', 'ok'],
    ]);
  });

  it('no adapter check uses the network', async () => {
    const refuse = (what: string) => () => {
      throw new Error(`${what} was called by an adapter check`);
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(refuse('fetch'));
    const connectSpy = vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(refuse('connect'));
    const lookupSpy = vi.spyOn(dns, 'lookup').mockImplementation(refuse('lookup') as never);

    // Every adapter of the build, with and without its secrets set.
    for (const adapter of ADAPTERS) {
      const set = Object.fromEntries(adapter.secrets.map((s) => [`studio/${adapter.id}/${s.name}`, VALUE]));
      for (const values of [{}, set]) {
        const findings = await adapterFindings(target(adapter, values));
        expect(findings.length, adapter.id).toBeGreaterThan(0);
        // A check that tried the network would have thrown and become this warning.
        expect(
          findings.filter((f) => f.message.includes('could not run')),
          adapter.id,
        ).toEqual([]);
        expect(JSON.stringify(findings), adapter.id).not.toContain(VALUE);
      }
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(connectSpy).not.toHaveBeenCalled();
    expect(lookupSpy).not.toHaveBeenCalled();
  });

  it('findings are redacted', async () => {
    const leaky = (doctor: AdapterDescriptor<string>['doctor']): AdapterDescriptor<string> => ({
      ...toyAdapter('toy.leaky', { doctor }),
      secrets: [{ name: 'API_KEY', purpose: 'A toy value.', required: true }],
    });
    const stored = { 'studio/toy.leaky/API_KEY': VALUE };

    // A finding that holds the value as a Secret, in its text, in its fix and in a field of its own.
    const careless = leaky(
      async () =>
        [
          { level: 'fail', message: `the key ${VALUE} was refused`, fix: `replace ${VALUE}` },
          { level: 'warn', message: Secret.of(VALUE) },
          { level: 'ok', message: 'fine', authorization: `Bearer ${VALUE}`, detail: { value: Secret.of(VALUE) } },
          { level: 'loud', message: { nested: Secret.of(VALUE) } },
        ] as unknown as DoctorFinding[],
    );
    const findings = await adapterFindings(target(careless, stored));
    expect(findings).toEqual([
      {
        receptionist: 'studio',
        adapter: 'toy.leaky',
        level: 'fail',
        message: 'the key [redacted] was refused',
        fix: 'replace [redacted]',
      },
      { receptionist: 'studio', adapter: 'toy.leaky', level: 'warn', message: '[redacted]' },
      // Only level, message and fix leave the adapter.
      { receptionist: 'studio', adapter: 'toy.leaky', level: 'ok', message: 'fine' },
      // An unknown level is a warning; a message that is not text is printed redacted.
      { receptionist: 'studio', adapter: 'toy.leaky', level: 'warn', message: '{"nested":"[redacted]"}' },
    ]);
    expect(JSON.stringify(findings)).not.toContain(VALUE);

    // A thrown message holding the value, own or from the install default, is redacted as well.
    const throwing = leaky(async () => {
      throw new Error(`cannot sign with ${VALUE}`);
    });
    expect(await adapterFindings(target(throwing, stored))).toMatchObject([
      { level: 'warn', message: 'toy.leaky: the doctor check could not run: cannot sign with [redacted]' },
    ]);
    const viaInstall = await adapterFindings(
      target(
        leaky(async () => [{ level: 'ok', message: `using ${INSTALL_VALUE}` }]),
        { '_install/toy.leaky/API_KEY': INSTALL_VALUE },
      ),
    );
    expect(viaInstall.map((f) => f.message)).toEqual([
      'using [redacted]',
      'toy.leaky: API_KEY is read from the install default; studio has no value of its own',
    ]);

    // Through `doctor` and `adapters check` on a real home nothing printed holds the value either.
    const home = await homeWith('studio');
    writeSecretsEnv(home, stored);
    const options = {
      capabilities: TOY_CAPABILITIES,
      adapters: [secretsLocal, careless],
      choose: chooseToy('toy.leaky'),
    };
    const cli = adapterCli(home, options);
    const viaDoctor = await cli.mechanism.doctor(home);
    expect(viaDoctor.filter((f) => f.adapter === 'toy.leaky')).toHaveLength(4);
    expect(JSON.stringify(viaDoctor)).not.toContain(VALUE);
    const checked = await cli.run('adapters', 'check', 'studio', 'toy');
    expect(checked.code).toBe(1);
    expect(checked.err).toBe('error: the key [redacted] was refused Fix: replace [redacted]\n');
    expect(checked.out + checked.err).not.toContain(VALUE);
  });
});
