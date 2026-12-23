import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { assertHomeSafe } from './guards.js';

/** An absolute instance home that passed `assertHomeSafe`. */
export type HomePath = string & { __brand: 'HomePath' };

/**
 * The instance home, in order: the `--home` flag, `CARDEA_HOME`, the home the installed user service
 * runs on (`cardea where service install`), then `cardea` under the XDG data directory
 * (`XDG_DATA_HOME`, else `$HOME/.local/share`). Under `CARDEA_TEST=1` the last two are refused, so a
 * test can never touch the real data directory. Throws when the home is unsafe.
 */
export function resolveHome(opts: { flag?: string; env: NodeJS.ProcessEnv }): HomePath {
  const { flag, env } = opts;
  let home: string;
  if (flag !== undefined && flag !== '') {
    home = resolve(flag);
  } else if (env.CARDEA_HOME !== undefined && env.CARDEA_HOME !== '') {
    home = resolve(env.CARDEA_HOME);
  } else {
    if (env.CARDEA_TEST === '1') {
      throw new Error(
        'Refusing the default Cardea home under CARDEA_TEST=1: tests must never use the XDG data directory. ' +
          'Set CARDEA_HOME or pass --home to a scratch directory.',
      );
    }
    home = serviceHome(env) ?? join(xdgDataHome(env), 'cardea');
  }
  assertHomeSafe(home);
  return home as HomePath;
}

function xdgDataHome(env: NodeJS.ProcessEnv): string {
  // The XDG spec ignores a relative XDG_DATA_HOME.
  const xdg = env.XDG_DATA_HOME;
  if (xdg !== undefined && isAbsolute(xdg)) return xdg;
  return join(env.HOME || homedir(), '.local', 'share');
}

/**
 * The home in the systemd user unit Cardea wrote, or undefined when there is none. Without it, a command
 * typed in a new terminal would quietly work on another home than the running service.
 */
function serviceHome(env: NodeJS.ProcessEnv): string | undefined {
  const xdg = env.XDG_CONFIG_HOME;
  const config = xdg !== undefined && isAbsolute(xdg) ? xdg : env.HOME ? join(env.HOME, '.config') : undefined;
  if (config === undefined) return undefined;
  let unit: string;
  try {
    unit = readFileSync(join(config, 'systemd', 'user', 'cardea.service'), 'utf8');
  } catch {
    return undefined;
  }
  if (!unit.startsWith('# Written by Cardea')) return undefined;
  const written = /^Environment=CARDEA_HOME=(\S+)$/m.exec(unit)?.[1];
  if (written === undefined) return undefined;
  // The unit's own syntax (where/service.ts): `%h` is the user's home and `%%` a percent sign.
  const home = written.replace(/%([h%])/g, (_, code: string) => (code === 'h' ? env.HOME || homedir() : '%'));
  return isAbsolute(home) ? home : undefined;
}
