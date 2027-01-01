// The text of every unit file Cardea writes, and the readers of that text. See index.ts for what each file
// is for, where it goes and which command removes it. A unit file holds paths and listener settings only,
// never a secret: `listenEnv` lets nothing else through.
/** Where a unit file of each kind lives, below the user's config folder. */
export const unitFilePath = {
  service: (name: string): string => `systemd/user/${name}.service`,
  container: (name: string): string => `containers/systemd/${name}.container`,
  timer: (name: string): string => `systemd/user/${name}.timer`,
} as const;

/** Whether a path below the config folder is a user service file. */
export const isServiceFile = (path: string): boolean => path.startsWith('systemd/user/') && path.endsWith('.service');

/** The unit of the machine's first Cardea home. */
export const FIRST_SERVICE_UNIT = 'cardea.service';

/** The container name of the first home's Podman service. */
export const DEFAULT_CONTAINER_NAME = 'cardea';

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
    `ContainerName=${layout.container ?? DEFAULT_CONTAINER_NAME}`,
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

/** The home a Node service unit names, exactly as the file has it (`%h` and `%%` not read back), or undefined. */
export const writtenHome = (text: string): string | undefined => /^Environment=CARDEA_HOME=(\S+)$/m.exec(text)?.[1];

/** The home a unit file runs, as it was written (`%%` read back as `%`), or undefined. */
export function unitHome(text: string): string | undefined {
  const volume = /^Volume=(\S+):\/data(?::Z)?$/m.exec(text);
  const written = writtenHome(text) ?? volume?.[1];
  return written?.replace(/%%/g, '%');
}

/** The port a home's operator listener answers on this machine, from its unit file: 8752 unless the file says another. */
export function operatorPortIn(text: string): number {
  const published = /^PublishPort=127\.0\.0\.1:(\d+):8752$/m.exec(text)?.[1];
  const set = /^Environment=CARDEA_PORT=(\d+)$/m.exec(text)?.[1];
  return Number(published ?? (text.includes('[Container]') ? undefined : set) ?? 8752);
}

/** Every port number a unit file names in its listener or voice settings, or publishes. */
export function portsIn(text: string): number[] {
  const found: number[] = [];
  for (const match of text.matchAll(
    /^(?:Environment=CARDEA_(?:PORT|PUBLIC_PORT|PUBLIC_DEFAULT_PORT|VOICE_PORT_BASE|VOICE_LINK_PORT)=(\d+)|PublishPort=[^:\s]+:(\d+):\d+)$/gm,
  )) {
    found.push(Number(match[1] ?? match[2]));
  }
  return found;
}

/** The CLI entry a Cardea service unit starts (`... <cli> start`), unescaped, or undefined. */
export function serviceUnitCli(text: string): string | undefined {
  return /^ExecStart=\S+ (\S+) start$/m.exec(text)?.[1]?.replace(/%%/g, '%');
}

/** Whether a unit file is one Cardea wrote. */
export const writtenByCardea = (text: string): boolean => text.startsWith('# Written by Cardea');

export const DOOR_UNIT = 'one-cardea.service';
export const DOOR_UNIT_FILE = unitFilePath.service(DOOR_UNIT.replace(/\.service$/, ''));
export const DEFAULT_DOOR_PORT = 8740;

export interface DoorUnit {
  node: string;
  cli: string;
  /** The account's config folder, when the environment names one; the service must find the same files. */
  configFolder?: string;
  port: number;
}

export function doorUnit(unit: DoorUnit): string {
  return [
    '# Written by Cardea (cardea door start). Holds no secret.',
    '[Unit]',
    'Description=Cardea: one page for all companies',
    'Wants=network-online.target',
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    ...(unit.configFolder === undefined ? [] : [`Environment=XDG_CONFIG_HOME=${literalPath(unit.configFolder)}`]),
    `Environment=CARDEA_DOOR_PORT=${unit.port}`,
    `ExecStart=${literalPath(unit.node)} ${literalPath(unit.cli)} door serve`,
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

/** The CLI path in a door unit's ExecStart, unescaped, or undefined. */
export function doorUnitCli(text: string): string | undefined {
  return /^ExecStart=\S+ (\S+) door serve$/m.exec(text)?.[1]?.replace(/%%/g, '%');
}

/** The loopback port in a door unit, or the default port when unset. */
export function doorUnitPort(text: string): number {
  const port = Number(/^Environment=CARDEA_DOOR_PORT=(\d+)$/m.exec(text)?.[1]);
  return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : DEFAULT_DOOR_PORT;
}

/** The XDG_CONFIG_HOME in a door unit, unescaped, or undefined. */
export function doorUnitConfigFolder(text: string): string | undefined {
  return /^Environment=XDG_CONFIG_HOME=(.+)$/m.exec(text)?.[1]?.trim().replace(/%%/g, '%');
}

/** A path systemd and sh both take as it is, with no quoting. */
const PLAIN_PATH = /^\/[A-Za-z0-9._/-]+$/;

/**
 * The update check and the timer that runs it once an hour. `heal` is the shell snippet that puts the
 * program folder back after an interrupted update (update/target.ts); it runs first when the paths are plain.
 */
export function timerUnits(
  home: string,
  node: string,
  cli: string,
  base: string | undefined,
  heal: string,
): { service: string; timer: string } {
  // A kill between the two folder moves of an update leaves app.old and no app; the CLI is in app,
  // so the timer puts app.old back first and the next run recovers from the journal.
  const exec =
    base !== undefined && PLAIN_PATH.test(base) && PLAIN_PATH.test(node) && PLAIN_PATH.test(cli)
      ? `/bin/sh -c 'cd ${base} && { ${heal}; }; exec ${node} ${cli} update auto'`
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
