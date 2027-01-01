// The user service that starts Cardea at boot (s11-where-it-runs): a systemd user unit that runs
// `cardea start` with Node, or a Podman container described by a Quadlet file, which systemd turns
// into the same `cardea.service`. Both are user services: nothing is installed for other users and
// nothing needs root. The same manager works on this machine and, through an SSH shell, on the
// operator's own server. A unit carries paths and listener settings only, never a secret.
//
// Several homes on one machine (s29-more-homes, PANT-3662): the first home keeps the names `cardea.service`,
// `cardea` and `cardea-update.timer`, as every install made before. Each other home gets names of its own,
// `cardea-<tag>`, where the tag comes from its path, and its own ports, so setting it up, updating it,
// restarting it or removing it never touches another. Which names a home has is read from the unit files
// themselves: a file that names the home keeps its names.
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, posix } from 'node:path';
import type { HostShell } from './host.js';

export const SERVICE_KINDS = ['systemd', 'podman'] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];

/** The names one home's service, container and update timer go by on a machine. */
export interface ServiceNames {
  /** `cardea` for the first home, `cardea-<tag>` for each other. */
  name: string;
  /** The unit both kinds end up as. */
  unit: string;
  /** Where each kind's file lives, below the user's config folder (`$XDG_CONFIG_HOME`, else `$HOME/.config`). */
  files: Readonly<Record<ServiceKind, string>>;
  /** The name of the container the Quadlet file starts. */
  container: string;
  /** The timer that runs `cardea update auto` for this home, and the files of the timer and its service. */
  timer: string;
  timerFiles: Readonly<{ service: string; timer: string }>;
}

/** The names that go with `name`. */
export function serviceNames(name: string): ServiceNames {
  return Object.freeze({
    name,
    unit: `${name}.service`,
    files: Object.freeze({ systemd: `systemd/user/${name}.service`, podman: `containers/systemd/${name}.container` }),
    container: name,
    timer: `${name}-update.timer`,
    timerFiles: Object.freeze({
      service: `systemd/user/${name}-update.service`,
      timer: `systemd/user/${name}-update.timer`,
    }),
  });
}

/** The first home's names: those of every install made before several homes could share a machine. */
export const DEFAULT_SERVICE_NAMES = serviceNames('cardea');
export const SERVICE_UNIT = DEFAULT_SERVICE_NAMES.unit;
export const UNIT_FILES = DEFAULT_SERVICE_NAMES.files;
export const CONTAINER_NAME = DEFAULT_SERVICE_NAMES.container;

/** The listener and voice settings a unit may carry: names and plain values only (core/listen-config.ts, core/voice-ports.ts). */
export const LISTEN_VARIABLES = [
  'CARDEA_HOST',
  'CARDEA_PORT',
  'CARDEA_PUBLIC_HOST',
  'CARDEA_PUBLIC_PORT',
  'CARDEA_PUBLIC_DEFAULT_PORT',
  'CARDEA_VOICE_PORT_BASE',
  'CARDEA_VOICE_LINK_PORT',
] as const;
const LISTEN_VALUE = /^[A-Za-z0-9.:_-]{1,253}$/;

/**
 * What a unit runs, in systemd's own syntax: a path is absolute, or starts with `%h` (the user's home
 * on the host the unit is on). Build one with `literalPath` or `homePath`.
 */
export interface ServiceLayout {
  /** The instance home (`CARDEA_HOME`). */
  home: string;
  /** systemd: the Node binary and the CLI entry (`dist/cli/main.js`). */
  node?: string;
  cli?: string;
  /** podman: the image the container runs. */
  image?: string;
  /** Listener settings, from `LISTEN_VARIABLES` only. */
  env?: Readonly<Record<string, string>>;
  /** podman: the operator port published on the host's loopback (default 8752). */
  port?: number;
  /** podman: the container's name (default `cardea`). */
  container?: string;
}

/** Characters a path in a unit cannot carry here: quotes, backslashes, `$`, whitespace and controls. */
const UNSAFE_PATH = /["'\\$\s\p{Cc}]/u;

export class ServiceLayoutError extends Error {
  override name = 'ServiceLayoutError';
}

/** An absolute path of this machine as a unit writes it: `%` doubled, refused when a unit could not hold it. */
export function literalPath(path: string): string {
  if (!path.startsWith('/')) throw new ServiceLayoutError(`${JSON.stringify(path)} is not an absolute path.`);
  if (UNSAFE_PATH.test(path)) {
    throw new ServiceLayoutError(
      'A path in the service file has a space, a quote, a "$" or a backslash; move the Cardea home or install to a path without one.',
    );
  }
  return path.replace(/%/g, '%%');
}

/** A path below the user's home on the host the unit runs on. */
export function homePath(relative: string): string {
  if (relative.startsWith('/') || UNSAFE_PATH.test(relative) || relative.includes('%')) {
    throw new ServiceLayoutError(`${JSON.stringify(relative)} is not a plain relative path.`);
  }
  return `%h/${relative}`;
}

/** The listener settings of `env` a unit carries; anything else, a secret above all, is left out. */
export function listenEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const name of LISTEN_VARIABLES) {
    const value = env[name];
    if (value !== undefined && value !== '' && LISTEN_VALUE.test(value)) kept[name] = value;
  }
  return kept;
}

function environmentLines(layout: ServiceLayout): string[] {
  const env = { CARDEA_HOME: layout.home, ...listenEnv(layout.env ?? {}) };
  return Object.entries(env).map(([name, value]) => `Environment=${name}=${value}`);
}

/** The systemd user unit that runs `cardea start` with Node. */
export function systemdUnit(layout: ServiceLayout): string {
  if (layout.node === undefined || layout.cli === undefined) {
    throw new ServiceLayoutError('A systemd unit needs the Node binary and the Cardea CLI path.');
  }
  return [
    '# Written by Cardea (cardea where service install). Holds no secret.',
    '[Unit]',
    'Description=Cardea receptionist service',
    'Wants=network-online.target',
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    ...environmentLines(layout),
    `ExecStart=${layout.node} ${layout.cli} start`,
    'Restart=on-failure',
    'RestartSec=5',
    'UMask=0077',
    'NoNewPrivileges=yes',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

/**
 * The Quadlet file of the Podman container: the image from this repository's Dockerfile, the home
 * mounted at `/data` and owned inside by the image's user 10001 (`keep-id`), the same hardening as
 * the README's `docker run`, and the listeners published on the host's loopback only.
 */
export function podmanQuadlet(layout: ServiceLayout): string {
  if (layout.image === undefined) throw new ServiceLayoutError('A Podman container needs an image.');
  const port = layout.port ?? 8752;
  const env = listenEnv(layout.env ?? {});
  const publicPort = env.CARDEA_PUBLIC_PORT;
  return [
    '# Written by Cardea (cardea where service install). Holds no secret.',
    '[Unit]',
    'Description=Cardea receptionist service (Podman)',
    'Wants=network-online.target',
    'After=network-online.target',
    '',
    '[Container]',
    `Image=${layout.image}`,
    `ContainerName=${layout.container ?? CONTAINER_NAME}`,
    `Volume=${layout.home}:/data:Z`,
    'UserNS=keep-id:uid=10001,gid=10001',
    'ReadOnly=true',
    'Tmpfs=/tmp',
    'DropCapability=ALL',
    'NoNewPrivileges=true',
    `PublishPort=127.0.0.1:${port}:8752`,
    ...(publicPort === undefined ? [] : [`PublishPort=127.0.0.1:${publicPort}:${publicPort}`]),
    ...(publicPort === undefined
      ? []
      : [`Environment=CARDEA_PUBLIC_PORT=${publicPort}`, 'Environment=CARDEA_PUBLIC_HOST=0.0.0.0']),
    '',
    '[Service]',
    'Restart=on-failure',
    'RestartSec=5',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

/** What a user service looks like now. `starts_at_boot` is false while the user's services wait for a login. */
export interface ServiceView {
  kind: ServiceKind;
  installed: boolean;
  enabled: boolean;
  active: boolean;
  /** Null when it could not be read. */
  starts_at_boot: boolean | null;
}

/** States of `systemctl is-enabled` that mean the unit file is there; the first three start it with the user manager. */
const ENABLED = new Set(['enabled', 'enabled-runtime', 'generated']);
const PRESENT = new Set([...ENABLED, 'disabled', 'static', 'linked', 'linked-runtime', 'indirect', 'transient']);

/** The shell snippet that names the config folder, then the unit file below it. */
// biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template.
export const CONFIG_FILE = 'f="${XDG_CONFIG_HOME:-$HOME/.config}/$1"';

export const NO_USER_MANAGER =
  'has no systemd user manager (systemctl --user does not answer); Cardea runs as a systemd user service or a Podman container started by one';

export class ServiceError extends Error {
  override name = 'ServiceError';
}

/** Why `kind` cannot run on the host of `shell`, or `undefined` when it can. */
export async function serviceProblem(shell: HostShell, kind: ServiceKind): Promise<string | undefined> {
  if ((await shell.run(['systemctl', '--user', 'show-environment'])).code !== 0) {
    return `${shell.where} ${NO_USER_MANAGER}.`;
  }
  if (kind === 'podman' && (await shell.run(['podman', '--version'])).code !== 0) {
    return `${shell.where} has no Podman (podman --version failed); install it or choose systemd.`;
  }
  return undefined;
}

/** Runs `argv`, or says what failed. */
export async function must(shell: HostShell, argv: readonly string[], what: string, input?: string): Promise<void> {
  const result = await shell.run(argv, input === undefined ? {} : { input });
  if (result.code !== 0) {
    const detail = result.stderr.trim().split('\n').slice(-3).join(' ').slice(0, 400);
    throw new ServiceError(`${what} failed on ${shell.where} (exit ${result.code})${detail ? `: ${detail}` : ''}.`);
  }
}

/** Whether the user's services start at boot without a login (`loginctl` Linger), or null when unknown. */
export async function lingers(shell: HostShell): Promise<boolean | null> {
  const result = await shell.run(['sh', '-c', 'loginctl show-user "$(id -un)" --property=Linger --value']);
  if (result.code !== 0) return null;
  return result.stdout.trim() === 'yes';
}

/** The line that says what to do when the user's services wait for a login. */
export function lingerNote(where: string): string {
  return `On ${where} the user's services start at the first login, not at boot: run sudo loginctl enable-linger "$(id -un)" there once so Cardea starts at boot.`;
}

/** Which kind of Cardea service the host of `shell` has a file for, if any; systemd first. */
export async function installedKind(
  shell: HostShell,
  names: ServiceNames = DEFAULT_SERVICE_NAMES,
): Promise<ServiceKind | undefined> {
  for (const kind of SERVICE_KINDS) {
    const found = await shell.run(['sh', '-c', `${CONFIG_FILE}; test -f "$f"`, 'sh', names.files[kind]]);
    if (found.code === 0) return kind;
  }
  return undefined;
}

/** One Cardea unit file, by its path below the config folder. */
export interface CardeaUnitFile {
  path: string;
  text: string;
}

/** The marker line between files in the listing below. */
const FILE_MARK = '==> cardea-unit-file ';
// biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansions, not a template.
const LIST_UNIT_FILES = [
  'd="${XDG_CONFIG_HOME:-$HOME/.config}"',
  'for f in "$d"/systemd/user/cardea*.service "$d"/containers/systemd/cardea*.container; do',
  `  if [ -f "$f" ]; then printf '\\n%s%s\\n' '${FILE_MARK}' "\${f#"$d"/}"; cat "$f"; fi`,
  'done',
].join('\n');

/** Every Cardea unit file on the host of `shell` (services, containers and update services), or undefined when they could not be listed. */
export async function cardeaUnitFiles(shell: HostShell): Promise<CardeaUnitFile[] | undefined> {
  const listed = await shell.run(['sh', '-c', LIST_UNIT_FILES]);
  if (listed.code !== 0) return undefined;
  const files: CardeaUnitFile[] = [];
  for (const part of listed.stdout.split(FILE_MARK).slice(1)) {
    const end = part.indexOf('\n');
    files.push({ path: part.slice(0, end === -1 ? undefined : end), text: end === -1 ? '' : part.slice(end + 1) });
  }
  return files;
}

/** The service name a unit file belongs to: `cardea-x` for `cardea-x.service`, `cardea-x.container` and `cardea-x-update.service`. */
export function unitNameOf(path: string): string {
  const file = basename(path).replace(/\.(service|container|timer)$/, '');
  return file.endsWith('-update') ? file.slice(0, -'-update'.length) : file;
}

/** The home a unit file runs, as it was written (`%%` read back as `%`), or undefined. */
export function unitHome(text: string): string | undefined {
  const env = /^Environment=CARDEA_HOME=(\S+)$/m.exec(text);
  const volume = /^Volume=(\S+):\/data(?::Z)?$/m.exec(text);
  const written = env?.[1] ?? volume?.[1];
  return written?.replace(/%%/g, '%');
}

/** A short tag for a home that is not the machine's first: a plain form of its folder name and a hash of its path. */
export function homeTag(home: string): string {
  const folder = basename(home.replace(/\/+$/, ''))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const hash = createHash('sha256').update(posix.resolve(home)).digest('hex').slice(0, 8);
  return `${folder === '' ? 'home' : folder}-${hash}`;
}

/** The names `home` has among `files`: those of a file that runs it, else the first names unless a file runs another home under them, else its own. */
export function namesAmong(files: readonly CardeaUnitFile[], home: string): ServiceNames {
  const same = (written: string | undefined) =>
    written !== undefined && posix.resolve(written.replace(/^%h(?=\/|$)/, homedir())) === posix.resolve(home);
  const mine = files.find((file) => same(unitHome(file.text)));
  if (mine !== undefined) return serviceNames(unitNameOf(mine.path));
  // A first-names file that names no home (written by hand, not by Cardea) is taken as this home's, as before
  // several homes: only a file that names another home moves this one to names of its own.
  const firstTaken = files.some((file) => {
    if (unitNameOf(file.path) !== DEFAULT_SERVICE_NAMES.name) return false;
    return unitHome(file.text) !== undefined;
  });
  return firstTaken ? serviceNames(`${DEFAULT_SERVICE_NAMES.name}-${homeTag(home)}`) : DEFAULT_SERVICE_NAMES;
}

/**
 * The names of `home`'s service on the host of `shell`. When the unit files cannot be listed this
 * gives the first names to a reader (as before several homes), and throws for `strict` callers,
 * which are about to write a file and must not take another home's.
 */
export async function resolveServiceNames(
  shell: HostShell,
  home: string,
  opts: { strict?: boolean } = {},
): Promise<ServiceNames> {
  const files = await cardeaUnitFiles(shell);
  if (files === undefined) {
    if (opts.strict === true) {
      throw new ServiceError(`The Cardea service files on ${shell.where} could not be listed, so nothing was written.`);
    }
    return DEFAULT_SERVICE_NAMES;
  }
  return namesAmong(files, home);
}

/** The port a home's operator listener answers on this machine, from its unit file: 8752 unless the file says another. */
export function operatorPortIn(text: string): number {
  const published = /^PublishPort=127\.0\.0\.1:(\d+):8752$/m.exec(text)?.[1];
  const set = /^Environment=CARDEA_PORT=(\d+)$/m.exec(text)?.[1];
  return Number(published ?? (text.includes('[Container]') ? undefined : set) ?? 8752);
}

/** Ports a second home starts from: one slot of ten operator ports each, voice blocks well clear of them. */
export const SECOND_HOME_PORTS = { operator: 8752, step: 10, voiceBase: 30_000, voiceStep: 300, slots: 400 } as const;

/** Every port number a unit file names in its listener or voice settings, or publishes. */
function portsIn(text: string): number[] {
  const found: number[] = [];
  for (const match of text.matchAll(
    /^(?:Environment=CARDEA_(?:PORT|PUBLIC_PORT|PUBLIC_DEFAULT_PORT|VOICE_PORT_BASE|VOICE_LINK_PORT)=(\d+)|PublishPort=[^:\s]+:(\d+):\d+)$/gm,
  )) {
    found.push(Number(match[1] ?? match[2]));
  }
  return found;
}

/**
 * The listener and voice settings a home other than the first runs with: what `env` sets, then what its
 * own unit file had, then a free slot no other Cardea unit file uses (nor `taken`). The first home gets `env` only.
 */
export function ownPorts(
  files: readonly CardeaUnitFile[],
  names: ServiceNames,
  env: Readonly<Record<string, string>>,
  taken: readonly number[] = [],
): Record<string, string> {
  if (names.name === DEFAULT_SERVICE_NAMES.name) return { ...env };
  const own = files.filter((file) => unitNameOf(file.path) === names.name && !file.path.endsWith('-update.service'));
  const kept: Record<string, string> = {};
  for (const file of own) {
    for (const match of file.text.matchAll(/^Environment=(CARDEA_[A-Z_]+)=(\S+)$/gm)) {
      const [, variable = '', value = ''] = match;
      if ((LISTEN_VARIABLES as readonly string[]).includes(variable)) kept[variable] = value;
    }
  }
  if (kept.CARDEA_PORT === undefined) {
    const used = new Set([
      ...taken,
      ...files.filter((file) => !own.includes(file)).flatMap((file) => portsIn(file.text)),
    ]);
    for (const port of Object.values(env)) if (/^\d+$/.test(port)) used.add(Number(port));
    const { operator, step, voiceBase, voiceStep, slots } = SECOND_HOME_PORTS;
    for (let slot = 1; slot <= slots; slot++) {
      const port = operator + step * slot;
      const voice = voiceBase + voiceStep * (slot - 1);
      if (used.has(port) || used.has(port + 1) || used.has(voice)) continue;
      Object.assign(kept, {
        CARDEA_PORT: String(port),
        CARDEA_PUBLIC_DEFAULT_PORT: String(port + 1),
        CARDEA_VOICE_PORT_BASE: String(voice),
      });
      break;
    }
    if (kept.CARDEA_PORT === undefined) throw new ServiceError('No free port was left for another Cardea home here.');
  }
  return { ...kept, ...env };
}

/** The state of `home`'s service (`names.unit`) as `kind` on the host of `shell`. */
export async function serviceState(
  shell: HostShell,
  kind: ServiceKind,
  names: ServiceNames = DEFAULT_SERVICE_NAMES,
): Promise<ServiceView> {
  const enabled = (await shell.run(['systemctl', '--user', 'is-enabled', names.unit])).stdout.trim();
  const active = (await shell.run(['systemctl', '--user', 'is-active', names.unit])).stdout.trim();
  const linger = await lingers(shell);
  const on = ENABLED.has(enabled);
  return {
    kind,
    installed: PRESENT.has(enabled),
    enabled: on,
    active: active === 'active',
    starts_at_boot: linger === null ? null : on && linger,
  };
}

/**
 * Writes the unit file of `kind`, enables it and (re)starts it. Returns the state and what the operator
 * should know. `names` are the home's own (`resolveServiceNames`); the first names by default.
 */
export async function installService(
  shell: HostShell,
  kind: ServiceKind,
  layout: ServiceLayout,
  names: ServiceNames = DEFAULT_SERVICE_NAMES,
): Promise<{ service: ServiceView; lines: string[] }> {
  const problem = await serviceProblem(shell, kind);
  if (problem !== undefined) throw new ServiceError(problem);
  const own = { ...layout, container: names.container };
  const text = kind === 'systemd' ? systemdUnit(own) : podmanQuadlet(own);
  const file = names.files[kind];
  await must(
    shell,
    ['sh', '-c', `${CONFIG_FILE}; umask 077; mkdir -p "$(dirname "$f")" && cat > "$f"`, 'sh', file],
    `Writing ${file}`,
    text,
  );
  await must(shell, ['systemctl', '--user', 'daemon-reload'], 'systemctl --user daemon-reload');
  // A Quadlet file is enabled by its own [Install] section; a unit file is enabled here. Restart, so
  // a service that already ran picks up the new file and the new code.
  if (kind === 'systemd') {
    await must(shell, ['systemctl', '--user', 'enable', names.unit], `Enabling ${names.unit}`);
  }
  await must(shell, ['systemctl', '--user', 'restart', names.unit], `Starting ${names.unit}`);
  const service = await serviceState(shell, kind, names);
  const lines = [
    `Wrote ${file} on ${shell.where} and started ${names.unit} (${kind}).`,
    ...(service.starts_at_boot === false ? [lingerNote(shell.where)] : []),
  ];
  return { service, lines };
}

/** Stops and disables `names`' service and deletes its file. False when there was none. */
export async function removeService(
  shell: HostShell,
  names: ServiceNames = DEFAULT_SERVICE_NAMES,
): Promise<{ removed: boolean; kind?: ServiceKind }> {
  const kind = await installedKind(shell, names);
  if (kind === undefined) return { removed: false };
  if (kind === 'systemd') await shell.run(['systemctl', '--user', 'disable', '--now', names.unit]);
  else await shell.run(['systemctl', '--user', 'stop', names.unit]);
  const file = names.files[kind];
  await must(shell, ['sh', '-c', `${CONFIG_FILE}; rm -f "$f"`, 'sh', file], `Removing ${file}`);
  await must(shell, ['systemctl', '--user', 'daemon-reload'], 'systemctl --user daemon-reload');
  return { removed: true, kind };
}
