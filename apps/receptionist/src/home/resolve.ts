import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import * as hostPath from 'node:path';
import { isAbsolute, join, resolve } from 'node:path';
import { signInHome } from '../where/sign-in-paths.js';
import { assertHomeSafe } from './guards.js';

/** An absolute instance home that passed `assertHomeSafe`. */
export type HomePath = string & { __brand: 'HomePath' };

/**
 * The instance home, in order: the `--home` flag, `CARDEA_HOME`, the home the installed user service
 * runs on (`cardea where service install`; on Windows the sign-in task's launcher), then the default of `defaultHome`. Under `CARDEA_TEST=1`
 * the last two are refused, so a test can never touch the real data directory. Throws when the home is
 * unsafe. `platform` is injectable so the Windows branch is tested on Linux.
 */
export function resolveHome(opts: { flag?: string; env: NodeJS.ProcessEnv; platform?: NodeJS.Platform }): HomePath {
  const { flag, env, platform = process.platform } = opts;
  let home: string;
  if (flag !== undefined && flag !== '') {
    home = resolve(flag);
  } else if (env.CARDEA_HOME !== undefined && env.CARDEA_HOME !== '') {
    home = resolve(env.CARDEA_HOME);
  } else {
    if (env.CARDEA_TEST === '1') {
      throw new Error(
        'Refusing the default Cardea home under CARDEA_TEST=1: tests must never use the real data directory. ' +
          'Set CARDEA_HOME or pass --home to a scratch directory.',
      );
    }
    // Windows has no systemd unit to read: there, the home the sign-in task's launcher runs (PANT-3728).
    home = (platform === 'win32' ? signInHome(env) : serviceHome(env)) ?? defaultHome({ env, platform });
  }
  assertHomeSafe(home);
  return home as HomePath;
}

/**
 * The home when nothing names one. On Windows it is `Cardea` under `%LOCALAPPDATA%` (else
 * `%USERPROFILE%\AppData\Local`), the per-user folder Windows apps keep their data in, which only that
 * user, SYSTEM and Administrators can read by default. Elsewhere it is `cardea` under the XDG data
 * directory (`XDG_DATA_HOME`, else `$HOME/.local/share`). `path` defaults to the host's, so the result is
 * a real path on the machine; a test passes `path.win32` to see the literal Windows path.
 */
export function defaultHome(opts: {
  env: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  path?: hostPath.PlatformPath;
}): string {
  const { env, platform = process.platform, path = hostPath } = opts;
  if (platform === 'win32') return path.join(localAppData(env, path), 'Cardea');
  return join(xdgDataHome(env), 'cardea');
}

function localAppData(env: NodeJS.ProcessEnv, path: hostPath.PlatformPath): string {
  // A relative value would put the home under whatever folder Cardea was started in.
  const local = env.LOCALAPPDATA;
  if (local !== undefined && path.isAbsolute(local)) return local;
  const profile = env.USERPROFILE;
  return path.join(profile !== undefined && path.isAbsolute(profile) ? profile : homedir(), 'AppData', 'Local');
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
