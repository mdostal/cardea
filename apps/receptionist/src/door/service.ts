// The user service of the shared page (PANT-4909), written like an install's (where/service.ts): a user unit with
// paths and no secret. Its name does not begin with `cardea`, because every `cardea*.service` is taken for the
// service of a company by the code that lists, updates and moves them.
//
// The text of the unit and every command to the service manager are in ../service-manager; this file runs them
// in order.
import {
  DOOR_UNIT,
  DOOR_UNIT_FILE,
  type DoorUnit,
  doorUnit,
  hasConfigFile,
  lingerNote,
  NO_USER_MANAGER,
  readConfigFile,
  removeConfigFile,
  userService,
  writeConfigFile,
} from '../service-manager/index.js';
import type { HostShell } from '../where/host.js';
import { lingers, must, ServiceError } from '../where/service.js';

export {
  DEFAULT_DOOR_PORT,
  DOOR_UNIT,
  DOOR_UNIT_FILE,
  type DoorUnit,
  doorUnit,
  doorUnitCli,
  doorUnitConfigFolder,
  doorUnitPort,
} from '../service-manager/index.js';

/** Writes the unit, enables it and (re)starts it. What the operator should know besides. */
export async function startDoorService(shell: HostShell, unit: DoorUnit): Promise<string[]> {
  if ((await shell.run(userService.showEnvironment())).code !== 0)
    throw new ServiceError(`${shell.where} ${NO_USER_MANAGER}.`);
  await must(shell, writeConfigFile(DOOR_UNIT_FILE), `Writing ${DOOR_UNIT_FILE}`, doorUnit(unit));
  await must(shell, userService.reload(), userService.reload().join(' '));
  await must(shell, userService.enable(DOOR_UNIT), `Enabling ${DOOR_UNIT}`);
  await must(shell, userService.restart(DOOR_UNIT), `Starting ${DOOR_UNIT}`);
  return (await lingers(shell)) === false ? [lingerNote(shell.where)] : [];
}

/** Stops it and keeps it stopped after a restart of the computer. False when there was none. */
export async function stopDoorService(shell: HostShell): Promise<boolean> {
  const found = await shell.run(hasConfigFile(DOOR_UNIT_FILE));
  if (found.code !== 0) return false;
  await must(shell, userService.disableNow(DOOR_UNIT), `Stopping ${DOOR_UNIT}`);
  return true;
}

/** Stops, disables and removes the unit file. False when there was none. */
export async function removeDoorService(shell: HostShell): Promise<boolean> {
  const found = await shell.run(hasConfigFile(DOOR_UNIT_FILE));
  if (found.code !== 0) return false;
  await must(shell, userService.disableNow(DOOR_UNIT), `Stopping ${DOOR_UNIT}`);
  await must(shell, removeConfigFile(DOOR_UNIT_FILE), `Removing ${DOOR_UNIT_FILE}`);
  await shell.run(userService.reload());
  return true;
}

/** Reads `one-cardea.service` from the user's config folder, or undefined when none is installed. */
export async function readDoorUnitFile(shell: HostShell): Promise<string | undefined> {
  const result = await shell.run(readConfigFile(DOOR_UNIT_FILE));
  if (result.code !== 0) return undefined;
  return result.stdout.trim() === '' ? undefined : result.stdout;
}
