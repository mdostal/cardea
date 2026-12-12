import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { assertHomeSafe } from './guards.js';

/** An absolute instance home that passed `assertHomeSafe`. */
export type HomePath = string & { __brand: 'HomePath' };

/**
 * The instance home, in order: the `--home` flag, `CARDEA_HOME`, then `cardea` under the XDG data
 * directory (`XDG_DATA_HOME`, else `$HOME/.local/share`). Under `CARDEA_TEST=1` the XDG default is refused,
 * so a test can never touch the real data directory. Throws when the home is unsafe.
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
    home = join(xdgDataHome(env), 'cardea');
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
