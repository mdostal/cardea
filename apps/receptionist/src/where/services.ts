// The `where` functions of `ctx.services` (s11-where-it-runs): the user service of this machine, the
// move to the operator's own server and the check call of a local model. The composition root gives
// the real shells; tests give fakes, so no test starts a service or reaches a host.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LlmAdapter, Registry } from '@cardea/conversation';
import { digitalocean } from '../adapters/host/digitalocean.js';
import { hetzner } from '../adapters/host/hetzner.js';
import { ionos } from '../adapters/host/ionos.js';
import { ovhUs } from '../adapters/host/ovh-us.js';
import { vultr } from '../adapters/host/vultr.js';
import { checkLocalModel, type ModelCheck } from '../adapters/llm/latency.js';
import type { HostAdapter } from '../contracts/host.js';
import type { HomeRuntime } from '../core/adapters.js';
import type { HomePath } from '../home/resolve.js';
import { readServerFacts, type ServerFacts } from '../public-address/server.js';
import type { Slug } from '../store/slug.js';
import { type Run, terminal } from './bootstrap.js';
import { type HostShell, inertShell, localShell, sshShell } from './host.js';
import { type InstallOnServerInput, type InstallOnServerResult, installOnServer } from './install-on-server.js';
import { checkoutRoot, gitArchive, type MoveDeps, type MoveInput, type MoveResult, moveReceptionist } from './move.js';
import { type PortFree, portFree } from './port-free.js';
import {
  cardeaUnitFiles,
  DEFAULT_SERVICE_NAMES,
  homeTag,
  installedKind,
  installService,
  listenEnv,
  literalPath,
  namesAmong,
  operatorPortIn,
  ownPorts,
  removeService,
  resolveServiceNames,
  ServiceError,
  type ServiceKind,
  type ServiceLayout,
  type ServiceNames,
  type ServiceView,
  serviceNames,
  serviceProblem,
  serviceState,
  unitNameOf,
} from './service.js';
import {
  defaultSignInHost,
  inertSignInHost,
  installSignIn,
  NOT_WINDOWS,
  removeSignIn,
  type SignInHost,
  type SignInKind,
  type SignInView,
  signInPort,
  signInState,
} from './sign-in-task.js';
import { createWholeInstall, type Standing, type WholeInstallDeps } from './whole-install.js';
import { runningService } from '../home/run-file.js';

/** Every way a home can start by itself: a systemd or Podman user service, or on Windows a sign-in task. */
export type HomeServiceKind = ServiceKind | SignInKind;
/** What the service of a home looks like now, on any of them. */
export type HomeServiceView = ServiceView | SignInView;

export interface ModelCheckResult {
  /** The model adapter the receptionist uses, or null when it has none. */
  adapter: string | null;
  check: ModelCheck | { checked: false; reason: 'none' };
}

type WholeInstall = ReturnType<typeof createWholeInstall>;

export interface WhereServices {
  host?: HostAdapter;
  hetzner?: HostAdapter;
  ionos?: HostAdapter;
  vultr?: HostAdapter;
  digitalocean?: HostAdapter;
  /** Makes a rented server one that answers calls, as scripts/install-server does (where/install-on-server.ts). */
  installOnServer(home: HomePath, input: InstallOnServerInput): Promise<InstallOnServerResult>;
  /** The Cardea user service of this machine, or null when there is none. */
  serviceState(home: HomePath): Promise<HomeServiceView | null>;
  /**
   * Writes and starts the user service that runs this home at boot (on Windows: at sign-in). No kind means this
   * computer's own: systemd, or on Windows a sign-in task. `fresh` leaves out this process's own listener
   * settings, for a home that is not this one (s29-org-menu): it gets ports of its own and nothing of this one's.
   */
  installService(
    home: HomePath,
    kind?: HomeServiceKind,
    opts?: { fresh?: boolean },
  ): Promise<{ service: HomeServiceView; lines: string[] }>;
  /** The kind `installService` makes when given none: `taskscheduler` on Windows, else `systemd`. */
  defaultKind?: HomeServiceKind;
  /** The port `home`'s operator listener answers on here, from its unit file; undefined when it has none. */
  servicePort(home: HomePath): Promise<number | undefined>;
  /** Stops and removes it. */
  removeService(home: HomePath): Promise<{ removed: boolean; lines: string[] }>;
  /** Moves one receptionist to the operator's own server (where/move.ts). */
  move(home: HomePath, input: MoveInput): Promise<MoveResult>;
  /** Whether this install answers, and which keys it still needs (whole-install.ts). */
  standing(home: HomePath): Promise<Standing>;
  /** Stops this install and writes all of it into one folder. */
  pack: WholeInstall['pack'];
  /** Makes this machine's install the one in a packed folder. */
  unpack: WholeInstall['unpack'];
  /** This install answers its numbers from now on. */
  answer: WholeInstall['answer'];
  /** What scripts/install-server wrote about this server; undefined on any other machine. */
  server(): ServerFacts | undefined;
  /** Times the receptionist's model when it runs on this machine. */
  checkModel(home: HomePath, slug: Slug): Promise<ModelCheckResult>;
}

export interface WhereDeps {
  host?: HostAdapter;
  hetzner?: HostAdapter;
  ionos?: HostAdapter;
  vultr?: HostAdapter;
  digitalocean?: HostAdapter;
  /** Runs a program at the person's terminal; default `terminal`, none under CARDEA_TEST. */
  terminal?: Run;
  /** The bytes of scripts/install-server; default the checkout's own. */
  installer?(): Promise<Uint8Array>;
  /** Shows each step of the install as it happens; default standard error at a terminal. */
  say?(line: string): void;
  /** This machine; default `localShell()`. */
  local?: HostShell;
  /** A shell on an SSH host; default `sshShell` over `local`. */
  ssh?(host: string): HostShell;
  /** Opens a home with its resolver, for the model check. */
  open?(home: HomePath): HomeRuntime;
  adapters?: Registry;
  /** The environment whose listener settings a unit carries. */
  env?: Readonly<Record<string, string | undefined>>;
  version: string;
  /** The Node binary and the CLI entry a systemd unit runs; default this process's. */
  node?: string;
  cli?: string;
  /** The checkout a Podman image is built from; default this one. */
  root?: string;
  packSource?: MoveDeps['packSource'];
  /** Whether a key is held here, and pointing the numbers at the public address, for moving a whole install. */
  install?: Pick<WholeInstallDeps, 'holdsKey' | 'repoint' | 'liveCalls' | 'running'>;
  server?(): ServerFacts | undefined;
  /** Whether a port of this computer is free, for a new home's listeners; default `portFree`. */
  portFree?: PortFree;
  /** The clock the model check times with; default `performance.now`. */
  now?: () => number;
  /** The operating system; default this one's. On Windows the service is a sign-in task (PANT-3728). */
  platform?: NodeJS.Platform;
  /** The parts of Windows the sign-in task touches; default the real ones, none under CARDEA_TEST. */
  signIn?: SignInHost;
  /** Whether a Cardea runs on `home` now; default its run file. */
  running?(home: HomePath): boolean;
}

export const WINDOWS_HAS_NO_SYSTEMD =
  'Windows has no systemd or Podman user service. On Windows Cardea starts when you sign in: cardea where service install --kind taskscheduler';
export const WINDOWS_ONE_HOME =
  'On Windows only the first Cardea home starts by itself at sign-in for now; start this one with cardea start in its own window.';

/** The CLI entry beside this module: `dist/cli/main.js` in a build. */
function defaultCli(): string {
  return fileURLToPath(new URL('../cli/main.js', import.meta.url));
}

export function createWhereServices(deps: WhereDeps): WhereServices {
  // Under CARDEA_TEST=1 nothing reaches this machine's services or a host unless a test gives its fakes.
  const testing = process.env.CARDEA_TEST === '1';
  const local = deps.local ?? (testing ? inertShell() : localShell());
  const ssh = deps.ssh ?? ((host: string) => (testing ? inertShell(host) : sshShell(host, local)));
  const env = deps.env ?? {};
  const image = `localhost/cardea:${deps.version}`;
  const platform = deps.platform ?? deps.signIn?.platform ?? process.platform;
  const windows = platform === 'win32';
  const running = deps.running ?? ((home: HomePath) => runningService(home) !== undefined);
  function signIn(home: HomePath) {
    const host = deps.signIn ?? (testing ? inertSignInHost(platform) : defaultSignInHost(platform, process.env));
    return { host, running: () => running(home) };
  }

  /** The home's own names and listener settings: a second home on this machine gets names and ports of its own. */
  async function ownSetup(
    home: HomePath,
    fresh = false,
  ): Promise<{ names: ServiceNames; listen: Record<string, string> }> {
    const files = await cardeaUnitFiles(local);
    if (files === undefined) {
      throw new ServiceError(`The Cardea service files on ${local.where} could not be listed, so nothing was written.`);
    }
    const names = namesAmong(files, home);
    if (!fresh) return { names, listen: ownPorts(files, names, listenEnv(env)) };
    // Another home than this process's: never the first names (this one may run them without a unit file), and
    // none of this process's ports, which are taken, not copied.
    const own = names.name === DEFAULT_SERVICE_NAMES.name ? serviceNames(`cardea-${homeTag(home)}`) : names;
    const mine = Object.values(listenEnv(env))
      .filter((value) => /^\d+$/.test(value))
      .map(Number);
    const taken = [8752, 8753, ...mine];
    // A slot another program of this computer listens on is no use: the service would never answer.
    for (;;) {
      const listen = ownPorts(files, own, {}, taken);
      const ports = [listen.CARDEA_PORT, listen.CARDEA_PUBLIC_DEFAULT_PORT].filter((one) => one !== undefined);
      const free = await Promise.all(ports.map((one) => (deps.portFree ?? portFree)(Number(one))));
      if (free.every(Boolean)) return { names: own, listen };
      taken.push(...ports.map(Number));
    }
  }

  async function layoutFor(home: HomePath, kind: ServiceKind, listen: Record<string, string>): Promise<ServiceLayout> {
    if (kind === 'systemd') {
      return {
        home: literalPath(home),
        node: literalPath(deps.node ?? process.execPath),
        cli: literalPath(deps.cli ?? defaultCli()),
        env: listen,
      };
    }
    const root = deps.root ?? checkoutRoot();
    const built = await local.run(['podman', 'build', '-t', image, '-f', `${root}/Dockerfile`, root]);
    if (built.code !== 0) {
      throw new ServiceError(
        `podman build of ${image} failed (exit ${built.code}); run it by hand in the Cardea checkout to see why.`,
      );
    }
    const port = Number(listen.CARDEA_PORT ?? 8752);
    return { home: literalPath(home), image, port: Number.isInteger(port) ? port : 8752, env: listen };
  }

  const whole = createWholeInstall({
    local,
    ...(deps.adapters ? { adapters: deps.adapters } : {}),
    ...(deps.install ?? {}),
  });

  return {
    ...whole,
    server: deps.server ?? (() => (testing ? undefined : readServerFacts())),
    ...(deps.host ? { host: deps.host } : testing ? {} : { host: ovhUs() }),
    ...(deps.hetzner ? { hetzner: deps.hetzner } : testing ? {} : { hetzner: hetzner() }),
    ...(deps.ionos ? { ionos: deps.ionos } : testing ? {} : { ionos: ionos() }),
    ...(deps.vultr ? { vultr: deps.vultr } : testing ? {} : { vultr: vultr() }),
    ...(deps.digitalocean ? { digitalocean: deps.digitalocean } : testing ? {} : { digitalocean: digitalocean() }),
    defaultKind: windows ? 'taskscheduler' : 'systemd',
    async serviceState(home) {
      if (windows) return signInState(home, signIn(home));
      const names = await resolveServiceNames(local, home);
      const kind = await installedKind(local, names);
      return kind === undefined ? null : serviceState(local, kind, names);
    },
    async installService(home, wanted, opts = {}) {
      const kind = wanted ?? (windows ? 'taskscheduler' : 'systemd');
      if (kind === 'taskscheduler' || kind === 'startup') {
        if (!windows) throw new ServiceError(NOT_WINDOWS);
        if (opts.fresh === true) throw new ServiceError(WINDOWS_ONE_HOME);
        return installSignIn(
          home,
          { node: deps.node ?? process.execPath, cli: deps.cli ?? defaultCli(), env: listenEnv(env) },
          signIn(home),
        );
      }
      if (windows) throw new ServiceError(WINDOWS_HAS_NO_SYSTEMD);
      const problem = await serviceProblem(local, kind);
      if (problem !== undefined) throw new ServiceError(problem);
      const { names, listen } = await ownSetup(home, opts.fresh === true);
      return installService(local, kind, await layoutFor(home, kind, listen), names);
    },
    async servicePort(home) {
      if (windows) return signInPort(home, signIn(home).host);
      const files = await cardeaUnitFiles(local);
      if (files === undefined) return undefined;
      const { name } = namesAmong(files, home);
      const own = files.find((file) => unitNameOf(file.path) === name && !file.path.endsWith('-update.service'));
      return own === undefined ? undefined : operatorPortIn(own.text);
    },
    async removeService(home) {
      if (windows) {
        const removed = await removeSignIn(home, signIn(home));
        return {
          removed: removed.removed,
          lines: removed.removed
            ? [
                removed.kind === 'taskscheduler'
                  ? 'Removed the scheduled task that started Cardea when you sign in to Windows.'
                  : 'Removed the Cardea launcher from your Startup folder.',
                'A Cardea that runs now keeps running until cardea stop.',
              ]
            : ['Cardea did not start by itself at sign-in on this computer.'],
        };
      }
      const names = await resolveServiceNames(local, home);
      const removed = await removeService(local, names);
      return {
        removed: removed.removed,
        lines: removed.removed
          ? [`Stopped and removed the ${removed.kind} user service ${names.unit} on this machine.`]
          : ['There was no Cardea user service for this home on this machine.'],
      };
    },
    move(home, input) {
      return moveReceptionist(home, input, {
        ssh,
        local,
        version: deps.version,
        ...(deps.adapters ? { adapters: deps.adapters } : {}),
        packSource: deps.packSource ?? gitArchive(local, deps.root ?? checkoutRoot()),
      });
    },
    installOnServer(home, input) {
      // A private repository has no published release to download: CARDEA_SERVER_RELEASE names one (its .sig beside it).
      const release = env.CARDEA_SERVER_RELEASE;
      return installOnServer(home, input, {
        ssh,
        local,
        terminal: deps.terminal ?? (testing ? () => false : terminal),
        installer: deps.installer ?? (() => readFile(join(deps.root ?? checkoutRoot(), 'scripts', 'install-server'))),
        ...(release ? { release } : {}),
        ...(deps.adapters ? { adapters: deps.adapters } : {}),
        say:
          deps.say ??
          ((line) => {
            if (!testing && process.stderr.isTTY) process.stderr.write(`${line}\n`);
          }),
      });
    },
    async checkModel(home, slug) {
      if (deps.open === undefined) throw new Error('The model check is not available in this process.');
      const runtime = deps.open(home);
      try {
        const choice = await runtime.choose(slug, 'llm');
        if (choice === null || choice === undefined)
          return { adapter: null, check: { checked: false, reason: 'none' } };
        const resolved = await runtime.resolver.get(slug, 'llm');
        if (!resolved.ok) {
          return {
            adapter: choice.adapterId,
            check: { checked: false, reason: 'failed', message: `the model could not be set up (${resolved.reason})` },
          };
        }
        return {
          adapter: choice.adapterId,
          check: await checkLocalModel(resolved.instance as LlmAdapter, deps.now ? { now: deps.now } : {}),
        };
      } finally {
        await runtime.close();
      }
    },
  };
}
