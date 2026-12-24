// How an operator starts Cardea at a terminal, as a command they can paste (PANT-3360). An install kept in one
// folder (`<folder>/program/app` beside `<folder>/bin/cardea`) is not on PATH, so its commands name the launcher.
import { accessSync, constants } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The root of the running app: `apps/receptionist/{src,dist}/core` is four folders below it. */
const APP = fileURLToPath(new URL('../../../..', import.meta.url));

export function cardeaCommand(app = APP): string {
  const launcher = resolve(app, '../../bin/cardea');
  if (!/^[\w./-]+$/.test(launcher)) return 'cardea';
  try {
    accessSync(launcher, constants.X_OK);
    return launcher;
  } catch {
    return 'cardea';
  }
}
