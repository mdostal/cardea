// The Cardeas on this computer (s29-org-menu, PANT-3663, D140): the list the company menu reads to link to the other
// installs of this account. Installs are walled (D10, D58), so the list is kept in no install: it is one file of the
// user account, `$XDG_CONFIG_HOME/cardea/installs.json` (else `$HOME/.config/cardea/installs.json`), private to it.
// Each entry is a name and a local address, and nothing else: no folder, no token, no receptionist, nothing of what an
// install holds. An entry is keyed on its address; a Cardea writes its own when it starts and when its menu is read.
// Under CARDEA_TEST=1 the list is off unless XDG_CONFIG_HOME names a scratch folder, so a test never writes the real one.
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { z } from 'zod';
import { mkdirPrivate } from './guards.js';
import { readPrivateFile, withHomeLock, writePrivateFile } from './private-file.js';
import type { HomePath } from './resolve.js';

export const INSTALLS_FILE = 'installs.json';

/** At most this many entries are kept; the oldest go first. */
export const MAX_INSTALLS = 50;

/** As a business name: at most 60 characters, one line. */
export const INSTALL_NAME_MAX = 60;

/** A local address: loopback only, a port, and nothing after the slash. */
export const LOCAL_ADDRESS = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/$/;

const entry = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(INSTALL_NAME_MAX)
    .regex(/^[^\p{Cc}]+$/u),
  address: z.string().regex(LOCAL_ADDRESS),
});
const file = z.strictObject({ installs: z.array(entry).max(MAX_INSTALLS) });

/** One Cardea on this computer: what the menu calls it and the address its page opens at. */
export type InstallEntry = z.infer<typeof entry>;

/** The address of the operator listener on `port` as the list keeps it. */
export function localAddress(port: number): string {
  return `http://127.0.0.1:${port}/`;
}

/** The name as the list keeps it: one line, trimmed and cut to fit; undefined when nothing is left. */
export function installName(name: string): string | undefined {
  const kept = name
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, INSTALL_NAME_MAX)
    .trim();
  return kept === '' ? undefined : kept;
}

export interface InstallsList {
  /** Every Cardea on this computer the list knows, in the order they were added. */
  read(): InstallEntry[];
  /** Adds `entry`, or renames the one at its address. */
  remember(entry: InstallEntry): void;
  /**
   * Takes the entry at `address` off the list (PANT-3702) and says whether there was one. Only the entry goes: no
   * home, file or service of that Cardea is touched, and it adds itself again when it starts.
   */
  forget(address: string): boolean;
}

/** A list that holds nothing and keeps nothing: where the account has no config folder, and in tests. */
export const NO_INSTALLS: InstallsList = { read: () => [], remember: () => {}, forget: () => false };

/** The folder the list lives in, or undefined when the account has none (or a test gave none). */
export function installsFolder(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const xdg = env.XDG_CONFIG_HOME;
  if (xdg !== undefined && isAbsolute(xdg)) return join(xdg, 'cardea');
  if (env.CARDEA_TEST === '1' || process.env.CARDEA_TEST === '1') return undefined;
  const home = env.HOME || homedir();
  return home ? join(home, '.config', 'cardea') : undefined;
}

/** Whether `path` is `home` or inside it. */
function within(home: string, path: string): boolean {
  const rel = relative(home, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * The list of this account. `home` is the install asking: a list that would land inside it is refused (NO_INSTALLS),
 * since what one install holds must never name another.
 */
export function openInstallsList(env: Readonly<Record<string, string | undefined>>, home: HomePath): InstallsList {
  const folder = installsFolder(env);
  if (folder === undefined || within(home, folder)) return NO_INSTALLS;
  // The private-file helpers write whole files through a temp file and a lock in one folder; here that folder is
  // the account's, not an install's.
  const dir = folder as HomePath;
  const read = (): InstallEntry[] => {
    let text: string | undefined;
    try {
      text = readPrivateFile(dir, INSTALLS_FILE);
    } catch {
      return [];
    }
    if (text === undefined) return [];
    try {
      const parsed = file.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data.installs : [];
    } catch {
      return [];
    }
  };
  const write = (kept: InstallEntry[]): void =>
    writePrivateFile(dir, INSTALLS_FILE, `${JSON.stringify({ installs: kept.slice(-MAX_INSTALLS) }, null, 2)}\n`);
  return {
    read,
    remember(next) {
      const checked = entry.parse(next);
      mkdirPrivate(folder);
      withHomeLock(dir, INSTALLS_FILE, () => {
        const kept = read();
        const at = kept.findIndex((one) => one.address === checked.address);
        if (at !== -1 && kept[at]?.name === checked.name) return;
        if (at === -1) kept.push(checked);
        else kept[at] = checked;
        write(kept);
      });
    },
    forget(address) {
      if (!LOCAL_ADDRESS.test(address)) return false;
      let gone = false;
      withHomeLock(dir, INSTALLS_FILE, () => {
        const kept = read();
        const left = kept.filter((one) => one.address !== address);
        gone = left.length !== kept.length;
        if (gone) write(left);
      });
      return gone;
    },
  };
}
