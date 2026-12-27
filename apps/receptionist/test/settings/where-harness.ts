// A home for the "where it runs" tests (s11-where-it-runs): the real setup, settings and operations
// over the test registry, with the `where` services built on fake hosts (test/support/fake-host.ts):
// one plays this machine's service manager, one the operator's server behind SSH. A person at the
// terminal approves. Nothing reaches systemd, Podman, SSH or a network.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createProgram } from '../../src/cli/program.js';
import type { HomePath } from '../../src/home/resolve.js';
import type { CliRuntime } from '../../src/operations/commander.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { localShell } from '../../src/where/host.js';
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
  /** Every question put to that person, in order. */
  questions: string[];
}

export function whereHome(
  opts: {
    askSecret?: NonNullable<CliRuntime['askSecret']>;
    local?: FakeHost;
    remote?: FakeHost;
    deps?: Partial<WhereDeps>;
    /** The home's folder name; another name is another home on the same machine. */
    folder?: string;
  } = {},
): WhereHome {
  const h = setupHome([], opts.folder);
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
  const questions: string[] = [];
  const person: Pick<CliRuntime, 'isTerminal' | 'ask' | 'confirm'> = {
    isTerminal: true,
    ask: async (question) => {
      questions.push(question);
      return /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? 'yes';
    },
    confirm: async (question) => {
      questions.push(question);
      return true;
    },
  };
  return {
    ...h,
    local,
    remote,
    services,
    questions,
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

/** What the server's `cardea public-address check --json` reports after scripts/install-server (PANT-3688). */
export const ADDRESS_RECORD = { type: 'A', name: 'calls.example.org', value: '192.0.2.10' } as const;

/**
 * The server: Node 24 or Podman as asked; its `$HOME/.local/share/cardea` is a scratch folder. After
 * scripts/install-server (PANT-3688) its `/var/lib/cardea/moves` is one too, and `addressState` is what
 * `cardea public-address check` reports; `installFails` makes install-server fail with that text.
 */
export function fakeServer(
  opts: Parameters<typeof fakeHost>[0] & { addressState?: string; installFails?: string } = {},
): {
  host: FakeHost;
  base: string;
  home: HomePath;
} {
  const base = serverDisk('server-cardea');
  const home = join(base, 'home') as HomePath;
  const tar = localShell();
  const { addressState = 'answers', installFails, ...hostOpts } = opts;
  const host = fakeHost({
    where: SERVER,
    node: { path: '/usr/local/bin/node', version: 'v24.18.1' },
    ...hostOpts,
    async script(script, args, input) {
      const moves = script.includes('/var/lib/cardea/moves');
      // The settings, unpacked into the server's incoming folder.
      if ((script.includes('/incoming/') || moves) && script.includes('tar -xzf -')) {
        const dir = join(base, moves ? 'moves' : 'incoming', args[0] ?? '');
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const file = join(base, 'settings.tar.gz');
        writeFileSync(file, input ?? new Uint8Array(), { mode: 0o600 });
        return tar.run(['tar', '-xzf', file, '-C', dir]);
      }
      // `cardea where receive` on the server's own home, through the real operation.
      if (script.includes('where receive')) {
        const ctx = createOperationContext({ home, via: 'cli', services: {} as never });
        const from = moves ? join(base, 'moves', args[0] ?? '') : join(base, 'incoming', args[1] ?? '');
        const out = await operations.invoke(ctx, 'where.receive', { from });
        return { code: 0, stdout: JSON.stringify(out), stderr: '' };
      }
      if (script.includes('bash install-server')) {
        if (installFails !== undefined) return { code: 1, stdout: '', stderr: `cardea-server: ${installFails}\n` };
        return { code: 0, stdout: 'cardea-server: Cardea 0.0.0-test is installed\n', stderr: '' };
      }
      if (script.includes('public-address check --json')) {
        const records = addressState === 'answers' ? [] : [ADDRESS_RECORD];
        return { code: 0, stdout: JSON.stringify({ state: addressState, records }), stderr: '' };
      }
      return undefined;
    },
  });
  return { host, base, home };
}
