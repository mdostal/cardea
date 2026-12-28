// Shared set-up for the settings tests: a home made by the real create path, the real `cardea`
// program over the real operations with a registry that also holds a second (test) memory adapter, and
// readers for the settings row and the audit rows of one receptionist.

import { join } from 'node:path';
import type { AdapterDescriptor } from '@cardea/conversation';
import { toyAdapter } from '@cardea/conversation/testing';
import { ADAPTERS } from '../../src/adapters/index.js';
import { createProgram } from '../../src/cli/program.js';
import { openAccountMemory } from '../../src/core/account-memory.js';
import { coreServices, createReceptionist, initInstance } from '../../src/core/init.js';
import { type AdapterMechanism, createAdapterMechanism } from '../../src/core/main.js';
import { receptionistStatus } from '../../src/core/status.js';
import { readThinking } from '../../src/core/thinking.js';
import { rotateOperatorToken } from '../../src/core/token.js';
import type { HomePath } from '../../src/home/resolve.js';
import type { CliRuntime } from '../../src/operations/commander.js';
import { operations } from '../../src/operations/index.js';
import type { ChangeBy, OperationServices } from '../../src/operations/types.js';
import type { TypeId } from '../../src/settings/schema.js';
import { createSettingsServices, type SettingsService } from '../../src/settings/service.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { createSetupServices } from '../../src/wizard/setup.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { testHomeRoot } from '../support/test-home.js';

/** The OS account the test services record; a placeholder, never the account running the tests. */
export const OS_USER = 'operator-example';

/** A change made through the CLI with no confirmation. */
export const CLI: ChangeBy = { actor: 'operator', via: 'cli' };

/** A test adapter registered under the `memory` capability. */
export function memoryAdapter(id: `memory.${string}`): AdapterDescriptor<string> {
  return { ...toyAdapter('toy.memory'), id, capability: 'memory', title: `Test ${id}` } as AdapterDescriptor<string>;
}

/** The build's adapters (memory.builtin among them) plus the test adapter `memory.other`. */
export function testMechanism(extra: readonly AdapterDescriptor<string>[] = []): AdapterMechanism {
  return createAdapterMechanism({
    env: {},
    adapters: [...ADAPTERS, memoryAdapter('memory.other'), ...extra],
  });
}

export interface SettingsHome {
  home: HomePath;
  mechanism: AdapterMechanism;
  service: SettingsService;
  /** Adds a receptionist of `type` through the real create path. */
  add(name: string, type?: TypeId): Promise<void>;
  /** Runs `cardea <argv>` on this home. `confirm` plays the person at the prompt. */
  run(
    argv: string[],
    opts?: Pick<CliRuntime, 'confirm' | 'ask' | 'isTerminal' | 'askSecret'>,
  ): Promise<{ out: string; err: string; code: number }>;
  /** The stored settings row and revision of one receptionist. */
  stored(name: string): Promise<{ document: unknown; revision: string | undefined }>;
  audit(name: string): Promise<Record<string, unknown>[]>;
  /** Puts a rule block in the stored document as a later feature, or setup, would have: past the operations. */
  storeRuleBlock(name: string, block: string, value: unknown): Promise<void>;
  /** Puts a top-level block in the stored document past the operations, as the improvement loop writes one. */
  storeBlock(name: string, block: string, value: unknown): Promise<void>;
}

export interface SettingsHomeOptions {
  /** More test adapters in the registry (the channels tests' text channels). */
  adapters?: readonly AdapterDescriptor<string>[];
  /** More services for `run`, read when it runs (the channels tests' `channels`). */
  services?: () => Partial<OperationServices>;
}

/** An initialised home with the receptionist `studio` of the default type. */
export async function settingsHome(options: SettingsHomeOptions = {}): Promise<SettingsHome> {
  const home = join(testHomeRoot(), 'instance') as HomePath;
  const first = await initInstance(home, {
    slug: slug('studio'),
    brand: 'Example Studio',
    blurb: 'Design consulting.',
  });
  if (!first.ok) throw new Error(first.reason);
  const mechanism = testMechanism(options.adapters);
  const service = createSettingsServices({ registry: mechanism.registry, osUser: () => OS_USER });

  const withStore = async <T>(
    name: string,
    read: (store: Awaited<ReturnType<ReceptionistStores['get']>>) => Promise<T>,
  ) => {
    const registry = await openSystemStore(home);
    const stores = new ReceptionistStores(home, registry);
    try {
      return await read(await stores.get(slug(name)));
    } finally {
      await stores.closeAll();
      await registry.close();
    }
  };

  return {
    home,
    mechanism,
    service,
    async add(name, type) {
      const made = await createReceptionist(home, {
        slug: slug(name),
        brand: 'Example Studio',
        blurb: 'Design consulting.',
        ...(type ? { type } : {}),
      });
      if (!made.ok) throw new Error(made.reason);
    },
    async run(argv, opts = {}) {
      const out: string[] = [];
      const err: string[] = [];
      let code = 0;
      const program = createProgram({
        registry: operations,
        services: {
          ...coreServices,
          receptionistStatus,
          rotateOperatorToken,
          // No settings test runs `doctor`.
          doctor: async () => [],
          ...createSetupServices({ registry: mechanism.registry, open: mechanism.open }),
          ...mechanism.services,
          ...service,
          accountMemory: (home, slug) => openAccountMemory(mechanism, home, slug),
          thinking: (home, slug) => readThinking(mechanism, home, slug),
          ...options.services?.(),
        },
        env: { CARDEA_HOME: home, CARDEA_TEST: '1' },
        stdout: (text) => out.push(text),
        stderr: (text) => err.push(text),
        setExitCode: (value) => {
          code = value;
        },
        ...opts,
      });
      await program.parseAsync(argv, { from: 'user' });
      return { out: out.join(''), err: err.join(''), code };
    },
    stored: (name) =>
      withStore(name, async (store) => {
        const row = await store.get<{ document: string }>('select document from settings where singleton = 1');
        const meta = await store.get<{ value: string }>("select value from meta where key = 'settings_revision'");
        return { document: row === undefined ? undefined : JSON.parse(row.document), revision: meta?.value };
      }),
    audit: (name) =>
      withStore(name, (store) =>
        store.all<Record<string, unknown>>(
          `select kind, actor, setting_key, from_value, to_value, surface, os_user, confirmed_via, seeded
           from audit_log where kind in ('settings_changed', 'adapter_changed') order by rowid`,
        ),
      ),
    storeRuleBlock: (name, block, value) =>
      withStore(name, async (store) => {
        await store.run('update settings set document = json_set(document, ?, json(?)) where singleton = 1', [
          `$.response_rules.${block}`,
          JSON.stringify(value),
        ]);
      }),
    storeBlock: (name, block, value) =>
      withStore(name, async (store) => {
        await store.run('update settings set document = json_set(document, ?, json(?)) where singleton = 1', [
          `$.${block}`,
          JSON.stringify(value),
        ]);
      }),
  };
}

/** Everything a refused change must leave as it was. */
export async function snapshot(h: SettingsHome, name = 'studio'): Promise<unknown> {
  return { stored: await h.stored(name), audit: await h.audit(name) };
}

export { onCleanup };
