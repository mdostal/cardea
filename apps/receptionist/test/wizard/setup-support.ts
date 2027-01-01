// Shared set-up for the apply, rollback and simplest-path tests: the build's adapters (the built-in
// memory among them) and one test `numbers` adapter that has settings, a required and an optional
// protected value; the real setup services over them, with faults a test can inject; and readers for
// what a home holds afterwards.

import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AdapterDescriptor, Answers, Secret } from '@cardea/conversation';
import { z } from 'zod';
import { ADAPTERS } from '../../src/adapters/index.js';
import { createProgram } from '../../src/cli/program.js';
import { coreServices } from '../../src/core/init.js';
import { type AdapterMechanism, createAdapterMechanism } from '../../src/core/main.js';
import { receptionistStatus } from '../../src/core/status.js';
import { rotateOperatorToken } from '../../src/core/token.js';
import type { HomePath } from '../../src/home/resolve.js';
import type { CliRuntime } from '../../src/operations/commander.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices, SetupRequest } from '../../src/operations/types.js';
import { createSettingsServices } from '../../src/settings/service.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import { parseSlug } from '../../src/store/slug.js';
import { openSystemStore, type ReceptionistRow, type SystemAuditEntry } from '../../src/store/system-store.js';
import type { ApplyFaultPoint, ApplyFaults } from '../../src/wizard/apply.js';
import { createSetupServices } from '../../src/wizard/setup.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { testHomeRoot } from '../support/test-home.js';
import { testAdapter } from './support.js';

export const OS_USER = 'operator-example';

/** A `numbers` adapter with a setting, a required protected value and an optional one. */
export const NUMBERS_ALPHA: AdapterDescriptor<string> = {
  ...testAdapter('numbers.alpha', [
    {
      id: 'account',
      title: 'Alpha account',
      fields: [
        { name: 'ACCOUNT_KEY', label: 'Account key', kind: 'secret', required: true },
        { name: 'SIGNING_KEY', label: 'Signing key', kind: 'secret', required: false },
        { name: 'plan', label: 'Plan', kind: 'choice', required: true, choices: ['local', 'national'] },
      ],
    },
  ]),
  settingsSchema: z.strictObject({ plan: z.enum(['local', 'national']) }),
  secrets: [
    { name: 'ACCOUNT_KEY', purpose: 'Identifies the test account.', required: true, receptionistOnly: true },
    { name: 'SIGNING_KEY', purpose: 'Signs test requests.', required: false, receptionistOnly: true },
  ],
};

/** A second `memory` adapter with one optional setting and one optional protected value. */
export const MEMORY_OTHER: AdapterDescriptor<string> = {
  ...testAdapter('memory.other', [
    {
      id: 'store',
      title: 'Other memory',
      fields: [
        { name: 'ACCESS_KEY', label: 'Access key', kind: 'secret', required: false },
        { name: 'collection', label: 'Collection', kind: 'text', required: false },
      ],
    },
  ]),
  settingsSchema: z.strictObject({ collection: z.string().optional() }),
  secrets: [{ name: 'ACCESS_KEY', purpose: 'Reaches the test store.', required: false, receptionistOnly: true }],
};

export const MEMORY_KEY = 'memory.other.ACCESS_KEY';

export const ACCOUNT_KEY = 'numbers.alpha.ACCOUNT_KEY';
export const SIGNING_KEY = 'numbers.alpha.SIGNING_KEY';

/** The answers of a receptionist that uses the test numbers adapter; its protected values travel beside them. */
export function alphaAnswers(slug: string): Answers {
  return {
    slug,
    brand: 'Example Studio',
    blurb: 'Design consulting.',
    'recording.audio_default': true,
    'adapters.numbers': 'numbers.alpha',
    'numbers.alpha.plan': 'national',
  };
}

/** The answers of the simplest path, as a script gives them: identity and the recording choice. */
export function plainAnswers(slug: string): Answers {
  return { slug, brand: 'Example Studio', blurb: 'Design consulting.', 'recording.audio_default': false };
}

export const BY: SetupRequest['by'] = { actor: 'operator', via: 'cli' };

export function request(answers: Answers, secrets?: Record<string, Secret>): SetupRequest {
  return { answers, by: BY, ...(secrets ? { secrets: new Map(Object.entries(secrets)) } : {}) };
}

/** Faults a test arms: the next time apply reaches `point` (for `field`, when given), `fail` runs. */
export interface ArmedFaults extends ApplyFaults {
  arm(point: ApplyFaultPoint, fail: () => never, field?: string): void;
  seen: string[];
}

export function armedFaults(): ArmedFaults {
  let armed: { point: ApplyFaultPoint; fail: () => never; field?: string } | undefined;
  const faults: ArmedFaults = {
    seen: [],
    arm(point, fail, field) {
      armed = { point, fail, ...(field ? { field } : {}) };
    },
    hit(point, field) {
      faults.seen.push(field === undefined ? point : `${point} ${field}`);
      if (armed === undefined || armed.point !== point) return;
      if (armed.field !== undefined && armed.field !== field) return;
      const { fail } = armed;
      armed = undefined;
      fail();
    },
  };
  return faults;
}

export interface SetupHome {
  home: HomePath;
  mechanism: AdapterMechanism;
  faults: ArmedFaults;
  services: OperationServices;
  /** Runs `cardea <argv>` on this home over the real operations. `collect` plays the terminal. */
  /** `person` answers the confirmation questions, as a person at the terminal does. */
  run(
    argv: string[],
    collect?: CliRuntime['collect'],
    person?: Pick<CliRuntime, 'confirm' | 'ask' | 'isTerminal'>,
  ): Promise<{ out: string; err: string; code: number }>;
  rows(): Promise<ReceptionistRow[]>;
  systemAudit(): Promise<SystemAuditEntry[]>;
  settings(slug: string): Promise<Record<string, unknown>>;
  audit(slug: string): Promise<Record<string, unknown>[]>;
}

/** A home that does not exist yet, with the real setup services over the test registry and `extra` adapters, which replace the build's own of the same id. */
/** `folder` names the home's folder in the test's scratch space: two of them are two homes (PANT-3662). */
export function setupHome(extra: readonly AdapterDescriptor<string>[] = [], folder = 'instance'): SetupHome {
  const home = join(testHomeRoot(), folder) as HomePath;
  const mechanism = createAdapterMechanism({
    env: {},
    adapters: [...ADAPTERS.filter(({ id }) => !extra.some((own) => own.id === id)), NUMBERS_ALPHA, ...extra],
  });
  const faults = armedFaults();
  const services: OperationServices = {
    ...coreServices,
    receptionistStatus,
    rotateOperatorToken,
    // No setup test runs the `doctor` operation; they read the adapter findings from the mechanism.
    doctor: async () => [],
    ...createSetupServices({ registry: mechanism.registry, open: mechanism.open, faults, osUser: () => OS_USER }),
    ...mechanism.services,
    ...createSettingsServices({ registry: mechanism.registry, osUser: () => OS_USER }),
  };

  const withStore = async <T>(
    name: string,
    read: (store: Awaited<ReturnType<ReceptionistStores['get']>>) => Promise<T>,
  ): Promise<T> => {
    const parsed = parseSlug(name);
    if (!parsed.ok) throw new Error(parsed.reason);
    const registry = await openSystemStore(home);
    const stores = new ReceptionistStores(home, registry);
    try {
      return await read(await stores.get(parsed.slug));
    } finally {
      await stores.closeAll();
      await registry.close();
    }
  };
  const withRegistry = async <T>(read: (registry: Awaited<ReturnType<typeof openSystemStore>>) => Promise<T>) => {
    const registry = await openSystemStore(home);
    try {
      return await read(registry);
    } finally {
      await registry.close();
    }
  };

  return {
    home,
    mechanism,
    faults,
    services,
    async run(argv, collect, person) {
      const out: string[] = [];
      const err: string[] = [];
      let code = 0;
      const program = createProgram({
        registry: operations,
        services,
        env: { CARDEA_HOME: home, CARDEA_TEST: '1' },
        stdout: (text) => out.push(text),
        stderr: (text) => err.push(text),
        setExitCode: (value) => {
          code = value;
        },
        ...(collect ? { collect } : {}),
        ...person,
      });
      await program.parseAsync(argv, { from: 'user' });
      return { out: out.join(''), err: err.join(''), code };
    },
    rows: () => withRegistry((registry) => registry.listReceptionists()),
    systemAudit: () => withRegistry((registry) => registry.listSystemAudit()),
    settings: (slug) =>
      withStore(slug, async (store) => {
        const row = await store.get<{ document: string }>('select document from settings where singleton = 1');
        return JSON.parse(row?.document ?? '{}') as Record<string, unknown>;
      }),
    audit: (slug) =>
      withStore(slug, (store) => store.all<Record<string, unknown>>('select * from audit_log order by rowid')),
  };
}

/** Every entry under `root`, as a path relative to it; directories first, then what they hold. */
export function tree(root: string, rel = ''): string[] {
  return readdirSync(join(root, rel))
    .sort()
    .flatMap((name) => {
      const path = join(rel, name);
      return lstatSync(join(root, path)).isDirectory() ? [path, ...tree(root, path)] : [path];
    });
}

/** Every file under `root`, relative to it. */
export function files(root: string): string[] {
  return tree(root).filter((rel) => lstatSync(join(root, rel)).isFile());
}

/** What a failed run must leave as it was: every path, with the content hash of everything but the registry file. */
export function snapshot(home: string): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const rel of tree(home)) {
    const path = join(home, rel);
    if (lstatSync(path).isDirectory()) entries[rel] = 'dir';
    // A rolled-back transaction may still touch the registry's pages; its rows are compared instead.
    else if (rel.startsWith('instance.db')) entries[rel] = 'registry';
    else entries[rel] = createHash('sha256').update(readFileSync(path)).digest('hex');
  }
  return entries;
}

export function secretsEnv(home: string): string {
  try {
    return readFileSync(join(home, SECRETS_FILE), 'utf8');
  } catch {
    return '';
  }
}
