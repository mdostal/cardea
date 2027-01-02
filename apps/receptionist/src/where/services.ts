// The `where` functions of `ctx.services` (s11-where-it-runs): the user service of this machine, the
// move to the operator's own server and the check call of a local model. The composition root gives
// the real shells; tests give fakes, so no test starts a service or reaches a host.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LlmAdapter, Registry } from '@cardea/conversation';
import { digitalocean } from '../adapters/host/digitalocean.js';
import { hetzner } from '../adapters/host/hetzner.js';
import { ionos } from '../adapters/host/ionos.js';
import { ovhUs } from '../adapters/host/ovh-us.js';
import { vultr } from '../adapters/host/vultr.js';
import { ADAPTER_LABELS } from '../adapters/labels.js';
import { checkLocalModel, type ModelCheck } from '../adapters/llm/latency.js';
import type { HostAdapter } from '../contracts/host.js';
import type { HomeRuntime } from '../core/adapters.js';
import type { HomePath } from '../home/resolve.js';
import { readServerFacts, type ServerFacts } from '../public-address/server.js';
import { LAUNCH_AGENT_LABEL, launchAgentPath, macAgent } from '../service-manager/index.js';
import type { Slug } from '../store/slug.js';
import { DEFAULT_UPDATE_SOURCE, githubSource } from '../update/source.js';
import { compareVersions } from '../update/version.js';
import { type Run, terminal } from './bootstrap.js';
import { type HostShell, inertShell, localShell, sshShell } from './host.js';
import {
  type InstallOnServerInput,
  type InstallOnServerResult,
  installOnServer,
  type ServerInstallKit,
  serverInstallKit,
} from './install-on-server.js';
import {
  checkoutRoot,
  gitArchive,
  type MoveDeps,
  MoveError,
  type MoveInput,
  type MoveResult,
  moveReceptionist,
} from './move.js';
import { type PortFree, portFree } from './port-free.js';
import { RELEASE_FILES_LIST, ReleaseFileError, releaseFile, releaseFileSums } from './release-files.js';
import {
  type CardeaUnitFile,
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
import { createWholeInstall, type Standing, type WholeInstallDeps } from './whole-install.js';

export interface ModelCheckResult {
  /** The model adapter the receptionist uses, or null when it has none. */
  adapter: string | null;
  check: ModelCheck | { checked: false; reason: 'none' };
}

type WholeInstall = ReturnType<typeof createWholeInstall>;

/**
 * A failed check's message names the model by its plain label (PANT-4166): the adapter's error starts with its id,
 * such as `llm.openai-compatible: the provider could not be reached`, and the operator reads this line.
 */
function plainCheck(check: ModelCheck, adapterId: string): ModelCheck {
  const label = ADAPTER_LABELS[adapterId]?.label;
  if (check.checked || check.reason !== 'failed' || label === undefined) return check;
  return { ...check, message: check.message.replaceAll(adapterId, label) };
}

export interface WhereServices {
  host?: HostAdapter;
  hetzner?: HostAdapter;
  ionos?: HostAdapter;
  vultr?: HostAdapter;
  digitalocean?: HostAdapter;
  /** Makes a rented server one that answers calls, as the server installer does (where/install-on-server.ts). */
  installOnServer(home: HomePath, input: InstallOnServerInput): Promise<InstallOnServerResult>;
  /**
   * What that install needs from this machine, checked: asked before a server is ordered, so one that could not
   * be installed is never paid for. Throws a MoveError that says what is missing or wrong.
   */
  serverInstallKit(home: HomePath): Promise<ServerInstallKit>;
  /** The Cardea user service of this machine, or null when there is none. */
  serviceState(home: HomePath): Promise<ServiceView | null>;
  /**
   * Writes and starts the user service that runs this home at boot. `fresh` leaves out this process's own listener
   * settings, for a home that is not this one (s29-org-menu): it gets ports of its own and nothing of this one's.
   */
  installService(
    home: HomePath,
    kind: ServiceKind,
    opts?: { fresh?: boolean },
  ): Promise<{ service: ServiceView; lines: string[] }>;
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
  /** What the server installer wrote about this server; undefined on any other machine. */
  server(): ServerFacts | undefined;
  /** On macOS: the start-at-login entry the installer adds, and where its file is; undefined elsewhere. */
  loginEntry(): { name: string; file: string; present: boolean; stop: string } | undefined;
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
  /** The bytes of the server installer; default the release file of this version, checked (where/release-files.ts). */
  installer?(): Promise<Uint8Array>;
  /** The folder of this home's local update feed, when its releases come from a folder. */
  releaseFolder?(home: HomePath): Promise<string | undefined>;
  /** Fetches a release file; default `fetch`. */
  fetchImpl?: typeof fetch;
  /**
   * The version of the newest published release, which is the one a new server downloads and installs;
   * default GitHub's latest release of Cardea, and not asked under CARDEA_TEST unless a test gives it.
   */
  published?(): Promise<string | undefined>;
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
  /** The system this runs on, for the macOS start-at-login entry; default this process's, none under CARDEA_TEST. */
  platform?: NodeJS.Platform;
  /** The account's home folder, where macOS keeps that entry; default `homedir()`. */
  userHome?: string;
  /** Whether a port of this computer is free, for a new home's listeners; default `portFree`. */
  portFree?: PortFree;
  /** The clock the model check times with; default `performance.now`. */
  now?: () => number;
}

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
    if (!fresh) return { names, listen: await openPorts(files, names, listenEnv(env), []) };
    // Another home than this process's: never the first names (this one may run them without a unit file), and
    // none of this process's ports, which are taken, not copied.
    const own = names.name === DEFAULT_SERVICE_NAMES.name ? serviceNames(`cardea-${homeTag(home)}`) : names;
    const mine = Object.values(listenEnv(env))
      .filter((value) => /^\d+$/.test(value))
      .map(Number);
    return { names: own, listen: await openPorts(files, own, {}, [8752, 8753, ...mine]) };
  }

  /**
   * `ownPorts`, passing over a slot another program of this computer listens on: the service would never answer.
   * Ports `env` names and ports the home's own unit file had stay as they are (its own service may hold them).
   */
  async function openPorts(
    files: readonly CardeaUnitFile[],
    names: ServiceNames,
    set: Readonly<Record<string, string>>,
    skip: readonly number[],
  ): Promise<Record<string, string>> {
    const taken = [...skip];
    let before: string | undefined;
    for (;;) {
      const listen = ownPorts(files, names, set, taken);
      const ports = [listen.CARDEA_PORT, listen.CARDEA_PUBLIC_DEFAULT_PORT].filter((one) => one !== undefined);
      const free = await Promise.all(ports.map((one) => (deps.portFree ?? portFree)(Number(one))));
      // The same ports again: they were kept, not picked, so there is no other slot to try.
      if (free.every(Boolean) || ports.join() === before) return listen;
      before = ports.join();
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

  // A private repository has no published release to download: CARDEA_SERVER_RELEASE names one (its .sig beside it).
  const release = env.CARDEA_SERVER_RELEASE;
  const programRoot = deps.root ?? checkoutRoot();
  /** The server installer: a release file of its own, used only when it is the one this release names (D263). */
  const serverInstaller = async (home: HomePath): Promise<Uint8Array> => {
    if (deps.installer) return deps.installer();
    const feed = await deps.releaseFolder?.(home);
    try {
      return await releaseFile('install-server', {
        root: programRoot,
        version: deps.version,
        folders: [...(release ? [dirname(release)] : []), ...(feed ? [feed] : [])],
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      });
    } catch (error) {
      if (error instanceof ReleaseFileError) throw new MoveError(error.message);
      throw error;
    }
  };
  const published =
    deps.published ??
    (testing
      ? undefined
      : async () =>
          (
            await githubSource(DEFAULT_UPDATE_SOURCE.slice('github:'.length), {
              ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
            }).latest()
          )?.version);
  /**
   * With no archive handed over, the server downloads the newest published release. An older one than this
   * Cardea cannot take this install's backup (its data is newer), so that is found out here, before an order.
   */
  const serverWouldBeOlder = async (): Promise<void> => {
    if (release !== undefined || published === undefined) return;
    const byHand = `name its release archive with CARDEA_SERVER_RELEASE=<cardea-${deps.version}.tar.gz> (its .sig and its install file beside it)`;
    let newest: string | undefined;
    try {
      newest = await published();
    } catch (error) {
      throw new MoveError(
        `Cardea could not see which release a new server would install (${error instanceof Error ? error.message : String(error)}). Try again, or ${byHand}.`,
      );
    }
    let older: boolean;
    try {
      older = newest === undefined || compareVersions(newest, deps.version) < 0;
    } catch {
      older = true;
    }
    if (older) {
      throw new MoveError(
        `A new server would install ${newest === undefined ? 'no release at all: none is published' : `Cardea ${newest}, the newest published release`}, and this is Cardea ${deps.version}. An older Cardea cannot take over this install. Wait until ${deps.version} is published, or ${byHand}.`,
      );
    }
  };
  const installKit = async (home: HomePath): Promise<ServerInstallKit> => {
    await serverWouldBeOlder();
    const kit = await serverInstallKit({ installer: () => serverInstaller(home), ...(release ? { release } : {}) });
    // An `install` beside an archive of this very release is judged here, before anything is ordered or copied.
    // Beside an archive of another release it is the server installer that checks it, against that archive's list.
    if (release !== undefined && basename(release) === `cardea-${deps.version}.tar.gz`) {
      const beside = join(dirname(release), 'install');
      let bytes: Uint8Array | undefined;
      try {
        bytes = readFileSync(beside);
      } catch {
        bytes = undefined;
      }
      if (bytes !== undefined) {
        let want: string;
        try {
          want = releaseFileSums(readFileSync(join(programRoot, RELEASE_FILES_LIST), 'utf8')).install;
        } catch {
          throw new MoveError(
            `This Cardea has no readable ${RELEASE_FILES_LIST}, so ${beside} cannot be checked and is not used.`,
          );
        }
        if (createHash('sha256').update(bytes).digest('hex') !== want) {
          throw new MoveError(
            `${beside} is not the install of Cardea ${deps.version}: its SHA-256 differs from the one this release names. It was not used.`,
          );
        }
      }
    }
    return kit;
  };

  return {
    ...whole,
    server: deps.server ?? (() => (testing ? undefined : readServerFacts())),
    loginEntry() {
      if ((deps.platform ?? (testing ? undefined : process.platform)) !== 'darwin') return undefined;
      const file = launchAgentPath(deps.userHome ?? homedir());
      return { name: LAUNCH_AGENT_LABEL, file, present: existsSync(file), stop: macAgent.stopByHand() };
    },
    ...(deps.host ? { host: deps.host } : testing ? {} : { host: ovhUs() }),
    ...(deps.hetzner ? { hetzner: deps.hetzner } : testing ? {} : { hetzner: hetzner() }),
    ...(deps.ionos ? { ionos: deps.ionos } : testing ? {} : { ionos: ionos() }),
    ...(deps.vultr ? { vultr: deps.vultr } : testing ? {} : { vultr: vultr() }),
    ...(deps.digitalocean ? { digitalocean: deps.digitalocean } : testing ? {} : { digitalocean: digitalocean() }),
    async serviceState(home) {
      const names = await resolveServiceNames(local, home);
      const kind = await installedKind(local, names);
      if (kind === undefined) return null;
      // The folder the file was written below, found as the writing command finds it (service-manager/commands.ts):
      // a second home's file has another name, and XDG_CONFIG_HOME moves the folder.
      const config = process.env.XDG_CONFIG_HOME || join(process.env.HOME ?? homedir(), '.config');
      return { ...(await serviceState(local, kind, names)), file: join(config, names.files[kind]) };
    },
    async installService(home, kind, opts = {}) {
      const problem = await serviceProblem(local, kind);
      if (problem !== undefined) throw new ServiceError(problem);
      const { names, listen } = await ownSetup(home, opts.fresh === true);
      return installService(local, kind, await layoutFor(home, kind, listen), names);
    },
    async servicePort(home) {
      const files = await cardeaUnitFiles(local);
      if (files === undefined) return undefined;
      const { name } = namesAmong(files, home);
      const own = files.find((file) => unitNameOf(file.path) === name && !file.path.endsWith('-update.service'));
      return own === undefined ? undefined : operatorPortIn(own.text);
    },
    async removeService(home) {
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
    serverInstallKit: (home) => installKit(home),
    async installOnServer(home, input) {
      return installOnServer(
        home,
        { ...input, kit: input.kit ?? (await installKit(home)) },
        {
          ssh,
          local,
          terminal: deps.terminal ?? (testing ? () => false : terminal),
          installer: () => serverInstaller(home),
          ...(release ? { release } : {}),
          ...(deps.adapters ? { adapters: deps.adapters } : {}),
          say:
            deps.say ??
            ((line) => {
              if (!testing && process.stderr.isTTY) process.stderr.write(`${line}\n`);
            }),
        },
      );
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
        const check = await checkLocalModel(resolved.instance as LlmAdapter, deps.now ? { now: deps.now } : {});
        return { adapter: choice.adapterId, check: plainCheck(check, choice.adapterId) };
      } finally {
        await runtime.close();
      }
    },
  };
}
