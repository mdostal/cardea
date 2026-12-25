// The user service that starts Cardea at boot (s11-where-it-runs): a systemd user unit that runs
// `cardea start` with Node, or a Podman container described by a Quadlet file, which systemd turns
// into the same `cardea.service`. Both are user services: nothing is installed for other users and
// nothing needs root. The same manager works on this machine and, through an SSH shell, on the
// operator's own server. A unit carries paths and listener settings only, never a secret.
import type { HostShell } from './host.js';

export const SERVICE_KINDS = ['systemd', 'podman'] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];

/** The unit both kinds end up as. */
export const SERVICE_UNIT = 'cardea.service';
/** Where each kind's file lives, below the user's config folder (`$XDG_CONFIG_HOME`, else `$HOME/.config`). */
export const UNIT_FILES: Readonly<Record<ServiceKind, string>> = Object.freeze({
  systemd: 'systemd/user/cardea.service',
  podman: 'containers/systemd/cardea.container',
});
/** The name of the container the Quadlet file starts. */
export const CONTAINER_NAME = 'cardea';

/** The listener settings a unit may carry: names and plain values only (core/listen-config.ts). */
export const LISTEN_VARIABLES = ['CARDEA_HOST', 'CARDEA_PORT', 'CARDEA_PUBLIC_HOST', 'CARDEA_PUBLIC_PORT'] as const;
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
    `ContainerName=${CONTAINER_NAME}`,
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
const CONFIG_FILE = 'f="${XDG_CONFIG_HOME:-$HOME/.config}/$1"';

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

async function must(shell: HostShell, argv: readonly string[], what: string, input?: string): Promise<void> {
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
export async function installedKind(shell: HostShell): Promise<ServiceKind | undefined> {
  for (const kind of SERVICE_KINDS) {
    const found = await shell.run(['sh', '-c', `${CONFIG_FILE}; test -f "$f"`, 'sh', UNIT_FILES[kind]]);
    if (found.code === 0) return kind;
  }
  return undefined;
}

/** The state of `cardea.service` as `kind` on the host of `shell`. */
export async function serviceState(shell: HostShell, kind: ServiceKind): Promise<ServiceView> {
  const enabled = (await shell.run(['systemctl', '--user', 'is-enabled', SERVICE_UNIT])).stdout.trim();
  const active = (await shell.run(['systemctl', '--user', 'is-active', SERVICE_UNIT])).stdout.trim();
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
 * should know.
 */
export async function installService(
  shell: HostShell,
  kind: ServiceKind,
  layout: ServiceLayout,
): Promise<{ service: ServiceView; lines: string[] }> {
  const problem = await serviceProblem(shell, kind);
  if (problem !== undefined) throw new ServiceError(problem);
  const text = kind === 'systemd' ? systemdUnit(layout) : podmanQuadlet(layout);
  await must(
    shell,
    ['sh', '-c', `${CONFIG_FILE}; umask 077; mkdir -p "$(dirname "$f")" && cat > "$f"`, 'sh', UNIT_FILES[kind]],
    `Writing ${UNIT_FILES[kind]}`,
    text,
  );
  await must(shell, ['systemctl', '--user', 'daemon-reload'], 'systemctl --user daemon-reload');
  // A Quadlet file is enabled by its own [Install] section; a unit file is enabled here. Restart, so
  // a service that already ran picks up the new file and the new code.
  if (kind === 'systemd') {
    await must(shell, ['systemctl', '--user', 'enable', SERVICE_UNIT], `Enabling ${SERVICE_UNIT}`);
  }
  await must(shell, ['systemctl', '--user', 'restart', SERVICE_UNIT], `Starting ${SERVICE_UNIT}`);
  const service = await serviceState(shell, kind);
  const lines = [
    `Wrote ${UNIT_FILES[kind]} on ${shell.where} and started ${SERVICE_UNIT} (${kind}).`,
    ...(service.starts_at_boot === false ? [lingerNote(shell.where)] : []),
  ];
  return { service, lines };
}

/** Stops and disables the service and deletes its file. False when there was none. */
export async function removeService(shell: HostShell): Promise<{ removed: boolean; kind?: ServiceKind }> {
  const kind = await installedKind(shell);
  if (kind === undefined) return { removed: false };
  if (kind === 'systemd') await shell.run(['systemctl', '--user', 'disable', '--now', SERVICE_UNIT]);
  else await shell.run(['systemctl', '--user', 'stop', SERVICE_UNIT]);
  await must(shell, ['sh', '-c', `${CONFIG_FILE}; rm -f "$f"`, 'sh', UNIT_FILES[kind]], `Removing ${UNIT_FILES[kind]}`);
  await must(shell, ['systemctl', '--user', 'daemon-reload'], 'systemctl --user daemon-reload');
  return { removed: true, kind };
}

/** What a person does when this process cannot restart itself. */
export const RESTART_BY_HAND =
  'Cardea is not running as this computer’s service, so it cannot restart itself. Stop it where it runs (Ctrl+C) and run cardea start again.';

/**
 * Restarts the running service, for the browser's Phone line page (PANT-3453): only a process systemd started as
 * the user unit (systemd sets INVOCATION_ID) asks it, without waiting, so the answer goes out before the process
 * stops. Run by hand, or in a container where systemctl is not there, it says what the person does instead.
 */
export async function restartRunningService(
  shell: HostShell,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ restarted: true } | { restarted: false; how: string }> {
  if (!env.INVOCATION_ID || (await installedKind(shell)) !== 'systemd')
    return { restarted: false, how: RESTART_BY_HAND };
  const asked = await shell.run(['systemctl', '--user', '--no-block', 'restart', SERVICE_UNIT], { timeoutMs: 10_000 });
  return asked.code === 0 ? { restarted: true } : { restarted: false, how: RESTART_BY_HAND };
}
