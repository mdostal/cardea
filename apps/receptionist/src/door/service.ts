// The user service of the shared page (PANT-4909), written like an install's (where/service.ts): a systemd user unit
// with paths and no secret. Its name does not begin with `cardea`, because every `cardea*.service` is taken for the
// service of a company by the code that lists, updates and moves them.
import type { HostShell } from '../where/host.js';
import {
  CONFIG_FILE,
  lingerNote,
  lingers,
  literalPath,
  must,
  NO_USER_MANAGER,
  ServiceError,
} from '../where/service.js';

export const DOOR_UNIT = 'one-cardea.service';
export const DOOR_UNIT_FILE = `systemd/user/${DOOR_UNIT}`;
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

/** Writes the unit, enables it and (re)starts it. What the operator should know besides. */
export async function startDoorService(shell: HostShell, unit: DoorUnit): Promise<string[]> {
  if ((await shell.run(['systemctl', '--user', 'show-environment'])).code !== 0)
    throw new ServiceError(`${shell.where} ${NO_USER_MANAGER}.`);
  await must(
    shell,
    ['sh', '-c', `${CONFIG_FILE}; umask 077; mkdir -p "$(dirname "$f")" && cat > "$f"`, 'sh', DOOR_UNIT_FILE],
    `Writing ${DOOR_UNIT_FILE}`,
    doorUnit(unit),
  );
  await must(shell, ['systemctl', '--user', 'daemon-reload'], 'systemctl --user daemon-reload');
  await must(shell, ['systemctl', '--user', 'enable', DOOR_UNIT], `Enabling ${DOOR_UNIT}`);
  await must(shell, ['systemctl', '--user', 'restart', DOOR_UNIT], `Starting ${DOOR_UNIT}`);
  return (await lingers(shell)) === false ? [lingerNote(shell.where)] : [];
}

/** Stops it and keeps it stopped after a restart of the computer. False when there was none. */
export async function stopDoorService(shell: HostShell): Promise<boolean> {
  const found = await shell.run(['sh', '-c', `${CONFIG_FILE}; test -f "$f"`, 'sh', DOOR_UNIT_FILE]);
  if (found.code !== 0) return false;
  await must(shell, ['systemctl', '--user', 'disable', '--now', DOOR_UNIT], `Stopping ${DOOR_UNIT}`);
  return true;
}

/** Stops, disables and removes the unit file. False when there was none. */
export async function removeDoorService(shell: HostShell): Promise<boolean> {
  const found = await shell.run(['sh', '-c', `${CONFIG_FILE}; test -f "$f"`, 'sh', DOOR_UNIT_FILE]);
  if (found.code !== 0) return false;
  await must(shell, ['systemctl', '--user', 'disable', '--now', DOOR_UNIT], `Stopping ${DOOR_UNIT}`);
  await must(shell, ['sh', '-c', `${CONFIG_FILE}; rm -f "$f"`, 'sh', DOOR_UNIT_FILE], `Removing ${DOOR_UNIT_FILE}`);
  await shell.run(['systemctl', '--user', 'daemon-reload']);
  return true;
}

/** Reads `one-cardea.service` from the user's config folder, or undefined when none is installed. */
export async function readDoorUnitFile(shell: HostShell): Promise<string | undefined> {
  const result = await shell.run([
    'sh',
    '-c',
    `${CONFIG_FILE}; if [ -f "$f" ]; then cat "$f"; fi`,
    'sh',
    DOOR_UNIT_FILE,
  ]);
  if (result.code !== 0) return undefined;
  return result.stdout.trim() === '' ? undefined : result.stdout;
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
