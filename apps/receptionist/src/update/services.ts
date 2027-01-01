// The `update` functions of `ctx.services` (PANT-3318). The composition root gives the real shells;
// tests give fakes, so no test starts a service or reaches a host.
//
// Settings live with the other install settings in instance.db, under keys only these operations write
// (`cardea settings install set` refuses them, so `update.mode auto` always passes the D41 approval):
//   update.mode                     off (default) | notify | auto
//   update.source                   github:<owner>/<repo> (default github:mdostal/cardea) | folder:<path>
//   update.meeting_window_minutes   how long before a scheduled meeting auto never restarts (default 60)
//   update.failed                   the release auto last failed to install: auto does not try it again
//   update.tries                    a release that could not be made ready, and how often: `<version> <times>`
// The read-only token of a private repository is the install secret `update.github` TOKEN.
//
// notify and auto run from a systemd user timer, cardea-update.timer, beside cardea.service: stopping
// the service for an update never stops the update itself.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INSTALL_SCOPE, Secret, type SecretBackend, secretKey } from '@cardea/conversation';
import { createLocalSecretBackend } from '../adapters/secrets-local.js';
import { DOOR_UNIT, doorUnitCli, doorUnitConfigFolder, doorUnitPort, readDoorUnitFile } from '../door/service.js';
import { doorFolder } from '../door/store.js';
import { askService } from '../home/ask-service.js';
import { LOCAL_ADDRESS, openInstallsList } from '../home/installs-list.js';
import type { HomePath } from '../home/resolve.js';
import { runningService } from '../home/run-file.js';
import { isInsideGitWorkTree } from '../lifecycle/paths.js';
import type { ChangeBy } from '../operations/types.js';
import { storeUpdateSetting } from '../settings/update.js';
import { openSystemStore } from '../store/system-store.js';
import { type HostShell, inertShell, localShell, shQuote, sshShell } from '../where/host.js';
import { checkoutRoot, HEALTH_JS, PROBE, parseFacts, REMOTE_BASE, REMOTE_PORT } from '../where/move.js';
import {
  type CardeaUnitFile,
  cardeaUnitFiles,
  DEFAULT_SERVICE_NAMES,
  installedKind,
  operatorPortIn,
  resolveServiceNames,
  type ServiceKind,
  type ServiceNames,
  serviceNames,
  unitHome,
  unitNameOf,
} from '../where/service.js';
import { type ApplyResult, applyUpdate, discardUpdateCopies, newerRelease, pruneUpdateCopies } from './engine.js';
import { type GroupHome, groupTarget } from './group.js';
import { type MigrateReport, migrateHome } from './migrate.js';
import { judgeQuiet, meetingFacts, type Quiet, type QuietFacts } from './quiet.js';
import { type SendResult, sendRelease } from './send.js';
import { DEFAULT_UPDATE_SOURCE, folderSource, githubSource, parseSource, type ReleaseSource } from './source.js';
import { BACKUP_KEEP_DAYS, HEAL_APP, shellTarget, type UpdateTarget, withNotes } from './target.js';
import { trustedReleaseKeys } from './verify.js';
import { compareVersions } from './version.js';

export const UPDATE_MODES = ['off', 'notify', 'auto'] as const;
export type UpdateMode = (typeof UPDATE_MODES)[number];
export const UPDATE_KEYS = {
  mode: 'update.mode',
  source: 'update.source',
  window: 'update.meeting_window_minutes',
  available: 'update.available',
  failed: 'update.failed',
  tries: 'update.tries',
} as const;
export const MEETING_WINDOW_MINUTES = { default: 60, min: 0, max: 1440 } as const;
export const UPDATE_TOKEN_ADAPTER = 'update.github';
export const UPDATE_TOKEN_NAME = 'TOKEN';

export class UpdateError extends Error {
  override name = 'UpdateError';
}

export interface UpdateSettings {
  mode: UpdateMode;
  source: string;
  meetingWindowMinutes: number;
  /** Whether a read-only token is stored; the token itself is never read back. */
  tokenStored: boolean;
  /** The newest version the last notify check found, if it was newer. */
  available?: string;
  /** The release auto last failed to install; it waits for cardea update apply. */
  failed?: string;
}

/** The update settings as stored, with their defaults. */
export function updateSettingsOf(stored: Readonly<Record<string, string>>): Omit<UpdateSettings, 'tokenStored'> {
  const mode = UPDATE_MODES.find((m) => m === stored[UPDATE_KEYS.mode]) ?? 'off';
  const window = Number(stored[UPDATE_KEYS.window]);
  const { min, max } = MEETING_WINDOW_MINUTES;
  const available = stored[UPDATE_KEYS.available];
  const failed = stored[UPDATE_KEYS.failed];
  return {
    mode,
    source: stored[UPDATE_KEYS.source] ?? DEFAULT_UPDATE_SOURCE,
    meetingWindowMinutes:
      Number.isInteger(window) && window >= min && window <= max ? window : MEETING_WINDOW_MINUTES.default,
    ...(available === undefined || available === '' ? {} : { available }),
    ...(failed === undefined || failed === '' ? {} : { failed }),
  };
}

export interface CheckResult {
  where: string;
  running: string;
  latest: string | null;
  newer: boolean;
  source: string;
  mode: UpdateMode;
}

export type QuietReport = Quiet & { facts: QuietFacts; windowMinutes: number };

type By = ChangeBy;

/** True when a person confirmed at the terminal: the only way auto or a token takes effect (D41). */
const byAPerson = (by: By) => by.via === 'cli' && by.confirmedVia === 'prompt';

export interface UpdateServices {
  settings(home: HomePath): Promise<UpdateSettings>;
  /** Stores the mode, and installs or removes the timer that runs notify and auto. */
  setMode(home: HomePath, mode: UpdateMode, by: By): Promise<{ lines: string[] }>;
  setSource(home: HomePath, input: { source: string; token?: Secret }, by: By): Promise<UpdateSettings>;
  setWindow(home: HomePath, minutes: number, by: By): Promise<UpdateSettings>;
  check(home: HomePath, input: { host?: string }): Promise<CheckResult>;
  /**
   * Installs the newest release. Right before the stop it checks that no call is live and no meeting
   * is held (the service's, or the server's with host); whenQuiet also keeps the meeting window.
   */
  apply(home: HomePath, input: { host?: string; whenQuiet?: boolean }): Promise<ApplyResult>;
  /**
   * Copies the newest signed release of a folder here (`from`, default this install's folder source)
   * into the release folder of a server set up by cardea where move; its own timer installs it.
   */
  send(home: HomePath, input: { host: string; from?: string }): Promise<SendResult>;
  migrate(home: HomePath): Promise<MigrateReport>;
  quiet(home: HomePath): Promise<QuietReport>;
  /** What the timer runs: nothing when off, a check when notify, an update when auto and quiet. */
  auto(home: HomePath): Promise<{ mode: UpdateMode; lines: string[]; result?: ApplyResult }>;
  /**
   * Deletes this machine's database copies kept from earlier updates, for when a caller's data is
   * erased. A copy an unfinished update still needs is kept; `pendingKept` says so.
   */
  discardBackups(home: HomePath): Promise<{ pendingKept: boolean }>;
}

export interface UpdateDeps {
  version: string;
  env?: Readonly<Record<string, string | undefined>>;
  /** This machine; default `localShell()`. */
  local?: HostShell;
  ssh?(host: string): HostShell;
  /** The checkout that runs (`<base>/app`); default this one. */
  root?: string;
  node?: string;
  cli?: string;
  fetchImpl?: typeof fetch;
  secretBackend?: (home: HomePath) => SecretBackend;
  /** Live calls across the receptionists of the running service; default asks it. */
  liveCalls?(home: HomePath): Promise<number>;
  /** Overrides the target: the tests' fake install. */
  target?(home: HomePath, host: string | undefined): Promise<UpdateTarget>;
  now?: () => number;
  /** True inside the Cardea container, where the code cannot replace itself. */
  inContainer?: boolean;
}

function defaultCli(): string {
  return fileURLToPath(new URL('../cli/main.js', import.meta.url));
}

/** Live calls of every receptionist, asked of the running service; none when it does not run. */
async function askLiveCalls(home: HomePath): Promise<number> {
  const registry = await openSystemStore(home);
  let slugs: string[];
  try {
    slugs = (await registry.listReceptionists()).map((row) => row.slug);
  } finally {
    await registry.close();
  }
  let live = 0;
  for (const slug of slugs) {
    const answer = await askService(home, 'calls.live.list', { slug }, 5000);
    if (answer === undefined) return 0;
    if (!answer.ok) throw new UpdateError(`the running service did not list the live calls of ${slug}`);
    live += Array.isArray(answer.data.sessions) ? answer.data.sessions.length : 0;
  }
  return live;
}

/**
 * What a release is made ready with, as scripts/install does it. A release that brings its compiled program
 * (scripts/prebuilt.mjs, PANT-4303) gets only what it runs with, and nothing is compiled on this device; any other is
 * built whole, operator UI included. With a lower priority: a caller on the line goes first.
 */
export function nodeBuildScript(nodeDir: string): string {
  return [
    `export PATH=${shQuote(nodeDir)}:"$PATH"`,
    '(cd app.new',
    'if [ -f prebuilt.json ]; then set -- --omit=dev; else set --; fi',
    'nice -n 10 npm ci "$@" --ignore-scripts --no-audit --no-fund --loglevel=error && nice -n 10 npm run -s build)',
  ].join('\n');
}

/** Outcomes after which auto leaves a release to a person: trying it every hour would fail every hour. */
const FAILED_OUTCOMES: ReadonlySet<ApplyResult['outcome']> = new Set(['refused', 'rolled_back', 'rollback_failed']);
/** How often auto tries to make one release ready: one network fault must not keep a device on an old version. */
const BUILD_TRIES = 3;

/**
 * How long a version just started may take before its first answer. A small device brings every database up
 * to date and loads the whole program from a card first: a minute was not enough on a busy one, and a
 * healthy version was put back.
 */
export const HEALTH_WAIT_SECONDS = 180;

/** Asks `once` every second until it succeeds (exit 0) or the time is over (exit 1), by the clock. */
export const healthWaitScript = (once: string, seconds = HEALTH_WAIT_SECONDS) =>
  [
    `end=$(($(date +%s)+${seconds}))`,
    'while [ "$(date +%s)" -lt "$end" ]; do',
    `  if ${once}; then exit 0; fi`,
    '  sleep 1',
    'done',
    'exit 1',
  ].join('\n');

/**
 * How an update stops, starts and asks the service of one home. Each home on this machine has its own
 * service names (PANT-3662), so an update of one never touches another's; a server reached over ssh holds one home.
 */
export function serviceCommands(names: ServiceNames): {
  stop: string;
  start: string;
  runs: string;
  podmanHealth: string;
} {
  return {
    stop: `systemctl --user stop ${names.unit}`,
    start: `systemctl --user start ${names.unit}`,
    runs: `systemctl --user is-active ${names.unit} | grep -Eqx 'active|activating|reloading'`,
    podmanHealth: `podman healthcheck run ${names.container} >/dev/null 2>&1`,
  };
}

/** A path systemd and sh both take as it is, with no quoting. */
const PLAIN_PATH = /^\/[A-Za-z0-9._/-]+$/;

function timerUnits(home: string, node: string, cli: string, base?: string): { service: string; timer: string } {
  // A kill between the two folder moves of an update leaves app.old and no app; the CLI is in app,
  // so the timer puts app.old back first and the next run recovers from the journal.
  const exec =
    base !== undefined && PLAIN_PATH.test(base) && PLAIN_PATH.test(node) && PLAIN_PATH.test(cli)
      ? `/bin/sh -c 'cd ${base} && { ${HEAL_APP}; }; exec ${node} ${cli} update auto'`
      : `${node} ${cli} update auto`;
  return {
    service: [
      '# Written by Cardea (cardea update mode). Holds no secret.',
      '[Unit]',
      'Description=Cardea update check',
      '',
      '[Service]',
      'Type=oneshot',
      `Environment=CARDEA_HOME=${home}`,
      `ExecStart=${exec}`,
      'UMask=0077',
      '',
    ].join('\n'),
    timer: [
      '# Written by Cardea (cardea update mode).',
      '[Unit]',
      'Description=Cardea update check, hourly',
      '',
      '[Timer]',
      'OnCalendar=hourly',
      'RandomizedDelaySec=15min',
      'Persistent=true',
      '',
      '[Install]',
      'WantedBy=timers.target',
      '',
    ].join('\n'),
  };
}

/** The suffix of a home's update copy folders (target.ts): none for the first names, `-<tag>` for each other. */
export function copiesOf(names: ServiceNames): string {
  return names.name === DEFAULT_SERVICE_NAMES.name ? '' : names.name.slice(DEFAULT_SERVICE_NAMES.name.length);
}

/** Another home whose service Cardea wrote on this machine. */
export interface OtherHome {
  home: string;
  names: ServiceNames;
  kind: ServiceKind;
  /** The operator port of its service. */
  port: number;
  /** Whether its service runs the program folder `base`. */
  sameFolder: boolean;
}

/**
 * The homes other than `home` that a Cardea service file of this machine runs (PANT-3854), and whether each runs
 * the program folder `base`: a unit's `cardea start` from `<base>/app`, or a container of the image a local build
 * of `<base>` tags, `localhost/cardea:<version>`.
 */
export function otherHomes(
  files: readonly CardeaUnitFile[],
  home: string,
  names: ServiceNames,
  base: string,
): OtherHome[] {
  const resolved = (written: string) => posix.resolve(written.replace(/^%h(?=\/|$)/, homedir()));
  const app = `${posix.resolve(base)}/app/`;
  const found = new Map<string, OtherHome>();
  for (const file of files) {
    if (file.path.endsWith('-update.service')) continue;
    const kind: ServiceKind | undefined = file.path.endsWith('.container')
      ? 'podman'
      : file.path.startsWith('systemd/user/') && file.path.endsWith('.service')
        ? 'systemd'
        : undefined;
    const name = unitNameOf(file.path);
    const written = unitHome(file.text);
    if (kind === undefined || name === names.name || written === undefined || found.has(name)) continue;
    const other = resolved(written);
    if (other === posix.resolve(home)) continue;
    const cli = /^ExecStart=\S+ (\S+) start$/m.exec(file.text)?.[1]?.replace(/%%/g, '%');
    const sameFolder =
      kind === 'systemd'
        ? cli !== undefined && posix.resolve(cli).startsWith(app)
        : /^Image=localhost\/cardea:\S+$/m.test(file.text);
    found.set(name, { home: other, names: serviceNames(name), kind, port: operatorPortIn(file.text), sameFolder });
  }
  return [...found.values()];
}

// biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template.
const CONFIG = 'f="${XDG_CONFIG_HOME:-$HOME/.config}/$1"';

export function createUpdateServices(deps: UpdateDeps): UpdateServices {
  const testing = process.env.CARDEA_TEST === '1';
  const env = deps.env ?? {};
  const local = deps.local ?? (testing ? inertShell() : localShell());
  const ssh = deps.ssh ?? ((host: string) => (testing ? inertShell(host) : sshShell(host, local)));
  const root = deps.root ?? checkoutRoot();
  const node = deps.node ?? process.execPath;
  const cli = deps.cli ?? defaultCli();
  const now = deps.now ?? Date.now;
  const inContainer = deps.inContainer ?? existsSync('/run/.containerenv');
  const backend = (home: HomePath) => deps.secretBackend?.(home) ?? createLocalSecretBackend({ home, env });
  const tokenKey = secretKey(INSTALL_SCOPE, UPDATE_TOKEN_ADAPTER, UPDATE_TOKEN_NAME);

  async function stored(home: HomePath): Promise<Record<string, string>> {
    const registry = await openSystemStore(home);
    try {
      return await registry.installSettings();
    } finally {
      await registry.close();
    }
  }

  async function store(home: HomePath, key: `update.${string}`, value: string, by: By | undefined): Promise<void> {
    await storeUpdateSetting(home, key, value, by?.via);
  }

  async function settings(home: HomePath): Promise<UpdateSettings> {
    const token = await backend(home).read(tokenKey);
    return { ...updateSettingsOf(await stored(home)), tokenStored: token !== undefined && token !== '' };
  }

  async function source(home: HomePath): Promise<ReleaseSource> {
    const spec = parseSource((await settings(home)).source);
    if (spec.kind === 'folder') return folderSource(spec.path);
    const token = await backend(home).read(tokenKey);
    return githubSource(spec.repo, {
      ...(token === undefined || token === '' ? {} : { token: Secret.of(token) }),
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    });
  }

  async function must(shell: HostShell, argv: string[], what: string, input?: string): Promise<string> {
    const result = await shell.run(argv, input === undefined ? {} : { input });
    if (result.code !== 0) {
      const text = (result.stderr.trim() || result.stdout.trim()).split('\n').slice(-2).join(' ').slice(0, 300);
      throw new UpdateError(`${what} failed on ${shell.where} (exit ${result.code})${text === '' ? '' : `: ${text}`}`);
    }
    return result.stdout;
  }

  /** The version installed on a server of `cardea where move`. */
  async function remoteVersion(shell: HostShell): Promise<string> {
    const text = await must(
      shell,
      ['sh', '-c', `cat "$HOME/${REMOTE_BASE}/app/apps/receptionist/package.json"`],
      'reading the installed version',
    );
    try {
      const version = (JSON.parse(text) as { version?: unknown }).version;
      if (typeof version === 'string') return version;
    } catch {
      // Falls through.
    }
    throw new UpdateError(`${shell.where} has no Cardea installed by cardea where move`);
  }

  /** This machine's install, laid out as `<base>/app`; refused for a developer checkout. */
  function localBase(): string {
    if (inContainer) {
      throw new UpdateError(
        'Cardea runs in a container here and cannot replace its own image; run cardea update apply --host <this server> from your own machine',
      );
    }
    if (isInsideGitWorkTree(root)) {
      throw new UpdateError(`${root} is a git checkout: a developer updates it with git pull, not cardea update`);
    }
    if (basename(root.replace(/\/+$/, '')) !== 'app') {
      throw new UpdateError(
        `${root} was not installed by scripts/install or cardea where move, so it cannot be updated in place`,
      );
    }
    return dirname(root.replace(/\/+$/, ''));
  }

  const nodeBuild = nodeBuildScript;
  const imageBuild = 'podman build -t "localhost/cardea:$3" -f app.new/Dockerfile app.new';
  const podmanMigrate =
    'podman run --rm --userns=keep-id:uid=10001,gid=10001 -v "$h:/data:Z" "localhost/cardea:$3" update migrate --json';

  /** Polls a shell health check for up to HEALTH_WAIT_SECONDS. */
  const shellHealth = (shell: HostShell, once: string, args: string[]) => async () => {
    const result = await shell.run(['sh', '-c', healthWaitScript(once), 'sh', ...args]);
    return result.code === 0;
  };

  /** One shell health check, asked once. */
  const shellOnce = (shell: HostShell, once: string, args: string[]) => async () =>
    (await shell.run(['sh', '-c', once, 'sh', ...args])).code === 0;

  async function realTarget(home: HomePath, host: string | undefined): Promise<UpdateTarget> {
    if (host !== undefined) {
      const shell = ssh(host);
      const names = DEFAULT_SERVICE_NAMES;
      const kind = await installedKind(shell, names);
      if (kind === undefined) throw new UpdateError(`${host} runs no Cardea service set up by cardea where move`);
      const facts = parseFacts(await must(shell, ['sh', '-c', PROBE], 'looking at the host'));
      if (kind === 'systemd' && facts.node === undefined) throw new UpdateError(`${host} has no Node on its PATH`);
      const nodePath = facts.node ?? 'node';
      return shellTarget({
        shell,
        base: REMOTE_BASE,
        home: 'home',
        build: kind === 'systemd' ? nodeBuild(dirname(nodePath)) : imageBuild,
        migrate: kind === 'systemd' ? '"$b/bin/cardea" update migrate --json' : podmanMigrate,
        stop: serviceCommands(names).stop,
        start: serviceCommands(names).start,
        ...podmanParts(kind, names),
        healthy:
          kind === 'systemd'
            ? shellHealth(shell, '"$1" -e "$3" "$2" >/dev/null 2>&1', [nodePath, String(REMOTE_PORT), HEALTH_JS])
            : shellHealth(shell, serviceCommands(names).podmanHealth, []),
        answers:
          kind === 'systemd'
            ? shellOnce(shell, '"$1" -e "$3" "$2" >/dev/null 2>&1', [nodePath, String(REMOTE_PORT), HEALTH_JS])
            : shellOnce(shell, serviceCommands(names).podmanHealth, []),
      });
    }
    const base = localBase();
    const names = await resolveServiceNames(local, home);
    const kind = await installedKind(local, names);
    if (kind === undefined) {
      throw new UpdateError(
        'No Cardea user service runs on this machine, so nothing could restart it: run cardea where service install first',
      );
    }
    const first = localTarget(home, names, kind, base, true);
    // Every other home on this program folder goes along (PANT-3854): left behind, it would run old code from
    // memory over the new folder, on databases not migrated.
    const files = (await cardeaUnitFiles(local)) ?? [];
    const others: GroupHome[] = [];
    const notes: string[] = [];
    for (const other of otherHomes(files, home, names, base)) {
      if (!other.sameFolder) continue;
      if (!existsSync(other.home)) {
        notes.push(`${other.names.unit} names the home ${other.home}, which is gone: it is left as it is.`);
      } else if (other.kind === 'podman' && kind !== 'podman') {
        notes.push(
          `${other.home} runs in a container and this update builds no image for it: it keeps its version until its own cardea update apply.`,
        );
      } else {
        others.push({
          home: other.home,
          target: localTarget(other.home as HomePath, other.names, other.kind, base, false),
        });
      }
    }
    notes.push(...byHand(home, files));
    const door = await localDoorTarget(base);
    return withNotes(groupTarget({ home, target: first }, others, door), notes);
  }

  /**
   * The shared page (`one-cardea.service`) when it runs this program folder `base` (PANT-4911):
   * stopped first, before any company, and started last with the new page (and put back last on rollback).
   */
  async function localDoorTarget(base: string): Promise<GroupHome | undefined> {
    const text = await readDoorUnitFile(local);
    if (text === undefined) return undefined;
    const unitCli = doorUnitCli(text);
    const app = `${posix.resolve(base)}/app/`;
    if (unitCli === undefined || !posix.resolve(unitCli).startsWith(app)) return undefined;
    const port = doorUnitPort(text);
    const configFolder = doorUnitConfigFolder(text);
    const folder = doorFolder(configFolder === undefined ? env : { ...env, XDG_CONFIG_HOME: configFolder });
    const before = folder === undefined ? undefined : runningService(folder)?.pid;
    const doorHealthUrl = `http://127.0.0.1:${port}/health`;
    const fetchImpl = deps.fetchImpl ?? fetch;
    const doorAnswers = async (): Promise<boolean> => {
      try {
        return (await fetchImpl(doorHealthUrl, { signal: AbortSignal.timeout(2000) })).ok;
      } catch {
        return false;
      }
    };
    const doorHealthy = async (): Promise<boolean> => {
      const end = performance.now() + HEALTH_WAIT_SECONDS * 1000;
      while (performance.now() < end) {
        const pid = folder === undefined ? undefined : runningService(folder)?.pid;
        if (before === undefined || pid !== before) {
          if (await doorAnswers()) return true;
        }
        await new Promise((done) => setTimeout(done, 1000));
      }
      return false;
    };
    const target = shellTarget({
      shell: local,
      base,
      home: base,
      copies: '-door',
      ownsCode: false,
      build: 'true',
      migrate: 'true',
      stop: `systemctl --user stop ${DOOR_UNIT}`,
      start: `systemctl --user start ${DOOR_UNIT}`,
      runs: `systemctl --user is-active ${DOOR_UNIT} | grep -Eqx 'active|activating|reloading'`,
      healthy: doorHealthy,
      answers: doorAnswers,
    });
    return { home: DOOR_UNIT, target: { ...target, leftOff: async () => [] } };
  }

  /** The steps of one home on this machine's program folder `base`; only the first home's (`ownsCode`) move the folders. */
  function localTarget(home: HomePath, names: ServiceNames, kind: ServiceKind, base: string, ownsCode: boolean) {
    const before = runningService(home)?.pid;
    const cliInApp = join('app', cli.slice(root.replace(/\/+$/, '').length + 1));
    return shellTarget({
      shell: local,
      base,
      home,
      copies: copiesOf(names),
      ownsCode,
      // A local Podman service still runs this machine's CLI, so its code is built as well as its image.
      build: kind === 'systemd' ? nodeBuild(dirname(node)) : `${nodeBuild(dirname(node))}\n${imageBuild}`,
      migrate:
        kind === 'systemd'
          ? `CARDEA_HOME="$h" ${shQuote(node)} ${shQuote(cliInApp)} update migrate --json`
          : podmanMigrate,
      stop: serviceCommands(names).stop,
      start: serviceCommands(names).start,
      // The home the update was asked for is started as it always was; another one only when it ran.
      ...(ownsCode ? {} : { runs: serviceCommands(names).runs }),
      ...podmanParts(kind, names),
      healthy:
        kind === 'systemd'
          ? () => localHealth(home, before)
          : shellHealth(local, serviceCommands(names).podmanHealth, []),
      answers:
        kind === 'systemd' ? () => localAnswers(home) : shellOnce(local, serviceCommands(names).podmanHealth, []),
    });
  }

  /**
   * The Cardeas in the account's list of installs that no service file of this machine runs: started by hand, so
   * no update can restart them. Each gets a line saying to restart it.
   */
  function byHand(home: HomePath, files: readonly CardeaUnitFile[]): string[] {
    const served = new Set(
      files.filter((file) => !file.path.endsWith('-update.service')).map((file) => operatorPortIn(file.text)),
    );
    return openInstallsList(env, home)
      .read()
      .filter((one) => !served.has(Number(LOCAL_ADDRESS.exec(one.address)?.[1])))
      .map(
        (one) =>
          `${one.name} (${one.address}) was started by hand, not by a service Cardea wrote: if it runs this program folder, restart it after the update so it runs the new version.`,
      );
  }

  /** Whether the service of `home` that runs now answers /health, asked once. */
  async function localAnswers(home: HomePath): Promise<boolean> {
    const service = runningService(home);
    if (service === undefined) return false;
    try {
      return (await (deps.fetchImpl ?? fetch)(`${service.operatorUrl}/health`, { signal: AbortSignal.timeout(5000) }))
        .ok;
    } catch {
      return false;
    }
  }

  /** Deletes old update copies when no update runs: auto does it as part of each update. */
  async function pruneCopies(home: HomePath): Promise<string[]> {
    try {
      const removed = await pruneUpdateCopies(await copiesTarget(home));
      return removed.length === 0
        ? []
        : [`Deleted database copies older than ${BACKUP_KEEP_DAYS} days: ${removed.join(', ')}.`];
    } catch {
      return [];
    }
  }

  /** This machine's install as a target only for its database copies: no service is needed. */
  async function copiesTarget(home: HomePath): Promise<UpdateTarget> {
    const base = localBase();
    // Each home keeps its copies in folders of its own (target.ts).
    const names = await resolveServiceNames(local, home);
    return shellTarget({
      shell: local,
      base,
      home,
      copies: copiesOf(names),
      build: 'false',
      migrate: 'false',
      stop: 'false',
      start: 'false',
      healthy: async () => false,
    });
  }

  function podmanParts(kind: ServiceKind, names: ServiceNames) {
    return kind === 'podman'
      ? { quadlet: names.files.podman, image: (version: string) => `localhost/cardea:${version}` }
      : {};
  }

  /** Waits up to HEALTH_WAIT_SECONDS for a new service process of `home` to answer /health. */
  async function localHealth(home: HomePath, before: number | undefined): Promise<boolean> {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const end = performance.now() + HEALTH_WAIT_SECONDS * 1000;
    while (performance.now() < end) {
      const service = runningService(home);
      if (service !== undefined && service.pid !== before) {
        try {
          const response = await fetchImpl(`${service.operatorUrl}/health`, { signal: AbortSignal.timeout(2000) });
          if (response.ok) return true;
        } catch {
          // Not yet.
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    return false;
  }

  /** The calls and meetings of this machine's service, or why they could not be read. */
  async function liveFacts(home: HomePath, at: number): Promise<QuietFacts | { failed: string }> {
    try {
      const liveCalls = await (deps.liveCalls ?? askLiveCalls)(home);
      return { liveCalls, ...(await meetingFacts(home, at)) };
    } catch (error) {
      return { failed: `what is live could not be read (${(error as Error).message})` };
    }
  }

  async function quiet(home: HomePath): Promise<QuietReport> {
    const windowMinutes = (await settings(home)).meetingWindowMinutes;
    const at = now();
    const facts = await liveFacts(home, at);
    if ('failed' in facts) {
      return { quiet: false, reason: facts.failed, facts: { liveCalls: 0, meetingsInProgress: 0 }, windowMinutes };
    }
    return { ...judgeQuiet(facts, { now: at, windowMinutes }), facts, windowMinutes };
  }

  /** What is live on a server of `cardea where move`, asked of its own service there. */
  async function remoteQuiet(host: string, person: boolean): Promise<Quiet> {
    const shell = ssh(host);
    const result = await shell.run(['sh', '-c', `"$HOME/${REMOTE_BASE}/bin/cardea" update quiet --json`]);
    try {
      const report = JSON.parse(result.stdout) as {
        liveCalls?: unknown;
        meetingsInProgress?: unknown;
        unreadable?: unknown;
      };
      if (result.code === 0 && typeof report.liveCalls === 'number' && typeof report.meetingsInProgress === 'number') {
        const unreadable = Array.isArray(report.unreadable) ? report.unreadable.map(String) : [];
        return judgeQuiet(
          {
            liveCalls: report.liveCalls,
            meetingsInProgress: report.meetingsInProgress,
            ...(unreadable.length === 0 ? {} : { unreadable }),
          },
          { now: now(), windowMinutes: 0, acceptUnreadable: person },
        );
      }
    } catch {
      // Falls through.
    }
    return { quiet: false, reason: `what is live on ${host} could not be read (cardea update quiet failed there)` };
  }

  /**
   * No call live and no meeting held: what a person's apply needs right before the stop, and what
   * ending an interrupted update needs. A person (`person`) goes on past a database that cannot be
   * opened, after a warning; the timer does not.
   */
  async function nothingLive(home: HomePath, host: string | undefined, person: boolean): Promise<Quiet> {
    if (host !== undefined) return remoteQuiet(host, person);
    const at = now();
    const facts = await liveFacts(home, at);
    if ('failed' in facts) return { quiet: false, reason: facts.failed };
    // The window before a meeting is auto's: a person may update just before one.
    return judgeQuiet(
      {
        liveCalls: facts.liveCalls,
        meetingsInProgress: facts.meetingsInProgress,
        ...(facts.unreadable === undefined ? {} : { unreadable: facts.unreadable }),
      },
      { now: at, windowMinutes: 0, acceptUnreadable: person },
    );
  }

  async function apply(
    home: HomePath,
    input: { host?: string; whenQuiet?: boolean },
    opts: { skip?: string } = {},
  ): Promise<ApplyResult> {
    const target = await (deps.target ?? realTarget)(home, input.host);
    // Every home the update stops must be quiet, not only the one it was started from.
    const homes = input.host === undefined ? (target.homes ?? [home]) : [home];
    const everyHome = async (check: (one: HomePath) => Promise<Quiet>): Promise<Quiet> => {
      const warnings: string[] = [];
      for (const one of homes) {
        const answer = await check(one as HomePath);
        if (!answer.quiet) return homes.length === 1 ? answer : { quiet: false, reason: `${one}: ${answer.reason}` };
        if (answer.warning !== undefined)
          warnings.push(homes.length === 1 ? answer.warning : `${one}: ${answer.warning}`);
      }
      return warnings.length === 0 ? { quiet: true } : { quiet: true, warning: warnings.join(' ') };
    };
    const current = input.host === undefined ? deps.version : await remoteVersion(ssh(input.host));
    const result = await applyUpdate({
      current,
      source: await source(home),
      keys: trustedReleaseKeys(root),
      target,
      quiet: () => everyHome(input.whenQuiet ? (one) => quiet(one) : (one) => nothingLive(one, input.host, true)),
      live: () => everyHome((one) => nothingLive(one, input.host, !input.whenQuiet)),
      ...(opts.skip === undefined ? {} : { skip: opts.skip }),
      // Only a person tries again to put back a version whose rollback failed.
      retryFailedRollback: !input.whenQuiet,
    });
    if (input.host === undefined && result.outcome === 'updated') await store(home, UPDATE_KEYS.failed, '', undefined);
    return result;
  }

  async function installTimer(home: HomePath): Promise<string[]> {
    if (inContainer || isInsideGitWorkTree(root)) localBase();
    const installed = basename(root.replace(/\/+$/, '')) === 'app';
    const units = timerUnits(home, node, cli, installed ? dirname(root.replace(/\/+$/, '')) : undefined);
    const { timer: TIMER, timerFiles: TIMER_FILES } = await resolveServiceNames(local, home, { strict: true });
    for (const [file, text] of [
      [TIMER_FILES.service, units.service],
      [TIMER_FILES.timer, units.timer],
    ] as const) {
      await must(
        local,
        ['sh', '-c', `${CONFIG}; umask 077; mkdir -p "$(dirname "$f")" && cat > "$f"`, 'sh', file],
        `writing ${file}`,
        text,
      );
    }
    await must(local, ['systemctl', '--user', 'daemon-reload'], 'systemctl --user daemon-reload');
    await must(local, ['systemctl', '--user', 'enable', '--now', TIMER], `systemctl --user enable --now ${TIMER}`);
    return [`Installed ${TIMER} on ${local.where}: it checks for a new release every hour.`];
  }

  async function removeTimer(home: HomePath): Promise<string[]> {
    const { timer: TIMER, timerFiles: TIMER_FILES } = await resolveServiceNames(local, home);
    const present = await local.run(['sh', '-c', `${CONFIG}; test -f "$f"`, 'sh', TIMER_FILES.timer]);
    if (present.code !== 0) return [];
    await local.run(['systemctl', '--user', 'disable', '--now', TIMER]);
    await must(
      local,
      ['sh', '-c', `${CONFIG}; rm -f "$f" "\${f%.timer}.service"`, 'sh', TIMER_FILES.timer],
      `removing ${TIMER}`,
    );
    await local.run(['systemctl', '--user', 'daemon-reload']);
    return [`Removed ${TIMER} from ${local.where}.`];
  }

  return {
    settings,
    async setMode(home, mode, by) {
      if (mode === 'auto' && !byAPerson(by)) {
        throw new UpdateError(
          'update.mode auto takes effect only when a person approves it at the terminal (cardea approve)',
        );
      }
      const lines = mode === 'off' ? await removeTimer(home) : await installTimer(home);
      await store(home, UPDATE_KEYS.mode, mode, by);
      lines.push(
        mode === 'off'
          ? 'Cardea no longer checks for updates by itself; cardea update check and cardea update apply still work.'
          : mode === 'notify'
            ? 'Cardea checks for a new release every hour and says so in cardea update check; it installs nothing by itself.'
            : 'Cardea installs each new verified release by itself, never during a call or near a scheduled meeting.',
      );
      return { lines };
    },
    async setSource(home, input, by) {
      const spec = parseSource(input.source);
      if (!byAPerson(by)) {
        throw new UpdateError(
          'the update source takes effect only when a person approves it at the terminal (cardea approve)',
        );
      }
      const value = spec.kind === 'github' ? `github:${spec.repo}` : `folder:${spec.path}`;
      if (input.token !== undefined) await backend(home).write(tokenKey, input.token.reveal());
      else if (spec.kind === 'folder') await backend(home).remove(tokenKey);
      await store(home, UPDATE_KEYS.source, value, by);
      return settings(home);
    },
    async setWindow(home, minutes, by) {
      await store(home, UPDATE_KEYS.window, String(minutes), by);
      return settings(home);
    },
    async check(home, input) {
      const current = input.host === undefined ? deps.version : await remoteVersion(ssh(input.host));
      const releases = await source(home);
      const latest = await releases.latest();
      const newer = latest !== undefined && compareVersions(latest.version, current) > 0;
      return {
        where: input.host ?? 'this machine',
        running: current,
        latest: latest?.version ?? null,
        newer,
        source: releases.label,
        mode: (await settings(home)).mode,
      };
    },
    apply,
    async send(home, input) {
      let from = input.from;
      if (from === undefined) {
        const spec = parseSource((await settings(home)).source);
        if (spec.kind !== 'folder') {
          throw new UpdateError(
            'this install takes its releases from GitHub: pass --from <folder>, the folder scripts/release-sign.mjs wrote',
          );
        }
        from = spec.path;
      }
      return sendRelease({ shell: ssh(input.host), from, keys: trustedReleaseKeys(root) });
    },
    migrate: (home) => migrateHome(home),
    quiet,
    async auto(home) {
      const { mode } = await settings(home);
      if (mode === 'off') return { mode, lines: ['update.mode is off: nothing to do.'] };
      if (mode === 'notify') {
        const pruned = await pruneCopies(home);
        const releases = await source(home);
        const newer = await newerRelease(releases, deps.version);
        await store(home, UPDATE_KEYS.available, newer?.version ?? '', undefined);
        return {
          mode,
          lines: [
            ...pruned,
            newer === undefined
              ? `Cardea ${deps.version} is the newest release.`
              : `Cardea ${newer.version} is available (running ${deps.version}); run cardea update apply.`,
          ],
        };
      }
      const { failed } = await settings(home);
      const result = await apply(home, { whenQuiet: true }, failed === undefined ? {} : { skip: failed });
      if (result.outcome !== 'waiting') await store(home, UPDATE_KEYS.available, '', undefined);
      let given = FAILED_OUTCOMES.has(result.outcome);
      if (result.outcome === 'build_failed' && result.to !== undefined) {
        const [version, times] = ((await stored(home))[UPDATE_KEYS.tries] ?? '').split(' ');
        const tries = version === result.to ? Number(times) + 1 : 1;
        await store(home, UPDATE_KEYS.tries, `${result.to} ${tries}`, undefined);
        given = !(tries < BUILD_TRIES);
        if (!given) result.lines.push(`The next hourly check tries ${result.to} again (${tries} of ${BUILD_TRIES}).`);
      }
      if (given && result.to !== undefined) {
        await store(home, UPDATE_KEYS.failed, result.to, undefined);
        result.lines.push(`Automatic updates skip ${result.to} from now on; cardea update apply tries it again.`);
      }
      return { mode, lines: result.lines, result };
    },
    async discardBackups(home) {
      let target: UpdateTarget;
      try {
        target = await copiesTarget(home);
      } catch {
        // A container or a developer checkout keeps no update copies on this machine.
        return { pendingKept: false };
      }
      return discardUpdateCopies(target);
    },
  };
}

/** The version in a checkout's package.json, for tests and messages. */
export function checkoutVersion(root: string): string | undefined {
  try {
    const version = (
      JSON.parse(readFileSync(join(root, 'apps/receptionist/package.json'), 'utf8')) as { version?: unknown }
    ).version;
    return typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}
