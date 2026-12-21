// A home for the "where it runs" tests (s11-where-it-runs): the real setup, settings and operations
// over the test registry, with the `where` services built on fake hosts (test/support/fake-host.ts):
// one plays this machine's service manager, one the operator's server behind SSH. A person at the
// terminal approves. Nothing reaches systemd, Podman, SSH or a network.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createProgram } from '../../src/cli/program.js';
import type { HomePath } from '../../src/home/resolve.js';
import type { CliRuntime } from '../../src/operations/commander.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { createWhereServices, type WhereDeps } from '../../src/where/services.js';
import { createSetupServices } from '../../src/wizard/setup.js';
import { type FakeHost, fakeHost } from '../support/fake-host.js';
import { testHomeRoot } from '../support/test-home.js';
import { OS_USER, setupHome } from '../wizard/setup-support.js';

/** The SSH host the tests move to: a reserved example name, never a real host. */
export const SERVER = 'server.example.org';
/** Where this machine's Node and CLI are, as the unit names them; placeholders. */
export const NODE = '/opt/node24/bin/node';
export const CLI = '/opt/cardea/apps/receptionist/dist/cli/main.js';

export interface WhereHome extends ReturnType<typeof setupHome> {
  local: FakeHost;
  remote: FakeHost;
  services: OperationServices;
  /** Runs `cardea <argv>` as a person at an interactive terminal who approves what is asked. */
  cli(argv: string[]): Promise<{ out: string; err: string; code: number }>;
}

export function whereHome(
  opts: {
    askSecret?: NonNullable<CliRuntime['askSecret']>;
    local?: FakeHost;
    remote?: FakeHost;
    deps?: Partial<WhereDeps>;
  } = {},
): WhereHome {
  const h = setupHome();
  const local = opts.local ?? fakeHost({ tar: true });
  const remote = opts.remote ?? fakeHost({ where: SERVER });
  const where = createWhereServices({
    local,
    ssh: (host) => {
      if (host !== SERVER) throw new Error(`the test reaches ${SERVER} only`);
      return remote;
    },
    open: h.mechanism.open,
    adapters: h.mechanism.registry,
    env: {},
    version: '0.0.0-test',
    node: NODE,
    cli: CLI,
    root: '/opt/cardea',
    packSource: async () => new TextEncoder().encode('cardea source archive (test)'),
    ...opts.deps,
  });
  const services: OperationServices = {
    ...h.services,
    ...createSetupServices({ registry: h.mechanism.registry, open: h.mechanism.open, where, osUser: () => OS_USER }),
    where,
  };
  const person: Pick<CliRuntime, 'isTerminal' | 'ask' | 'confirm'> = {
    isTerminal: true,
    ask: async (question) => (question.includes('"approve"') ? 'approve' : 'yes'),
    confirm: async () => true,
  };
  return {
    ...h,
    local,
    remote,
    services,
    async cli(argv) {
      const out: string[] = [];
      const err: string[] = [];
      let code = 0;
      const program = createProgram({
        registry: operations,
        services,
        env: { CARDEA_HOME: h.home, CARDEA_TEST: '1' },
        stdout: (text) => out.push(text),
        stderr: (text) => err.push(text),
        setExitCode: (value) => {
          code = value;
        },
        ...person,
        ...(opts.askSecret ? { askSecret: opts.askSecret } : {}),
      });
      await program.parseAsync(argv, { from: 'user' });
      return { out: out.join(''), err: err.join(''), code };
    },
  };
}

/** A folder in the test's scratch space that plays the server's own disk. */
export function serverDisk(name: string): HomePath {
  const dir = join(testHomeRoot(), name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir as HomePath;
}
