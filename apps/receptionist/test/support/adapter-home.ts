// Shared set-up for the adapter tests: an initialised home with registered receptionists, an
// in-memory secret backend, and the `cardea adapters` commands bound to the real adapter services.
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { encodeSecretKey, parseSecretKey, type SecretBackend } from '@cardea/conversation';
import { Command } from 'commander';
import { vi } from 'vitest';
import { localSecretsPath } from '../../src/adapters/secrets-local.js';
import { registerCommands } from '../../src/cli/commands/adapters.js';
import { type AdapterMechanism, type AdapterMechanismOptions, createAdapterMechanism } from '../../src/core/main.js';
import { bindCliRuntime, type CliRuntime } from '../../src/operations/commander.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import type { HomePath } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { addReceptionist, makeHome } from '../store/fixtures.js';
import { unusedSettingsServices, unusedSetupServices } from './settings-stubs.js';

/** A fresh home under TMPDIR with a registry and one registered receptionist per slug. */
export async function homeWith(...slugs: string[]): Promise<HomePath> {
  const home = makeHome();
  const registry = await openSystemStore(home);
  try {
    for (const slug of slugs) await addReceptionist(home, registry, slug);
  } finally {
    await registry.close();
  }
  return home;
}

/** The encoded `secrets.env` line name of `<scope>/<adapter-id>/<NAME>`. */
export function envName(key: string): string {
  return encodeSecretKey(parseSecretKey(key));
}

/** Writes `secrets.env` with the given `<scope>/<adapter-id>/<NAME>` values, mode 0600. */
export function writeSecretsEnv(home: string, values: Readonly<Record<string, string>>, head = ''): void {
  const lines = Object.entries(values).map(([key, value]) => `${envName(key)}=${value}`);
  const path = localSecretsPath(home);
  writeFileSync(path, `${head}${lines.map((line) => `${line}\n`).join('')}`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function readSecretsEnv(home: string): string {
  const path = localSecretsPath(home);
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

/** A secret backend in memory, keyed like `secrets.env`. */
export function memoryBackend(values: Readonly<Record<string, string>> = {}): SecretBackend {
  const store = new Map(Object.entries(values).map(([key, value]) => [envName(key), value]));
  return {
    read: async (key) => store.get(encodeSecretKey(key)),
    write: async (key, value) => {
      store.set(encodeSecretKey(key), value);
    },
    remove: async (key) => {
      store.delete(encodeSecretKey(key));
    },
  };
}

export interface AdapterCli {
  mechanism: AdapterMechanism;
  /** Runs `cardea <argv>` and returns what it printed and its exit code. */
  run(...argv: string[]): Promise<{ out: string; err: string; code: number }>;
}

/** The real `adapters` commands over the real adapter services, on `home`. */
export function adapterCli(home: HomePath, opts: AdapterMechanismOptions = {}): AdapterCli {
  const mechanism = createAdapterMechanism({ env: {}, ...opts });
  const services: OperationServices = {
    initInstance: vi.fn(async () => ({ ok: false as const, reason: 'not used in this test' })),
    createReceptionist: vi.fn(async () => ({ ok: false as const, reason: 'not used in this test' })),
    listReceptionists: vi.fn(async () => []),
    receptionistStatus: vi.fn(async () => []),
    doctor: vi.fn(async () => []),
    rotateOperatorToken: vi.fn(async () => ({ tokenId: 'sha256:000000000000' })),
    callRecords: vi.fn(async () => {
      throw new Error('callRecords is not used here');
    }),
    ...mechanism.services,
    ...unusedSettingsServices,
    settingsWizard: unusedSetupServices.settingsWizard,
  };
  return {
    mechanism,
    async run(...argv) {
      const out: string[] = [];
      const err: string[] = [];
      let code = 0;
      const runtime: CliRuntime = {
        registry: operations,
        services,
        env: { CARDEA_HOME: home, CARDEA_TEST: '1' },
        stdout: (text) => out.push(text),
        stderr: (text) => err.push(text),
        setExitCode: (value) => {
          code = value;
        },
      };
      const program = new Command('cardea').exitOverride();
      bindCliRuntime(program, runtime);
      registerCommands(program);
      await program.parseAsync(argv, { from: 'user' });
      return { out: out.join(''), err: err.join(''), code };
    },
  };
}
