// Who may open a private file or directory (PANT-3727, docs/research/windows-install.md 1.1 and 1.2).
//
// On Linux and macOS Cardea proves a file private by its mode (no group or other bits) and its owner (uid). On
// Windows neither exists: Node reports every file as mode 0666 (0444 when read-only), `chmod` only flips the
// read-only flag, and `process.getuid` is undefined. Access there is an access list (DACL), which Node does not
// read. This module is the Windows side: it gives a directory Cardea creates an access list that lets in only the
// current user, SYSTEM and Administrators (the default of a per-user folder under %LOCALAPPDATA%, and the
// Windows equivalent of 0700), and it checks a path by reading its access list as SDDL instead of its mode.
//
// Every Windows command is a seam on `AccessHost`, so the Windows branch runs in tests on Linux with the platform
// injected; nothing here runs on Linux or macOS. A check that cannot run (a command missing or failing) throws a
// plain message, so it never passes silently.
import { spawnSync } from 'node:child_process';
import { constants, lstatSync, openSync } from 'node:fs';
import { win32 } from 'node:path';

/** What a Windows command answered: its exit status and what it printed. */
export interface CommandResult {
  status: number | null;
  output: string;
}

/** The parts of the machine an access check touches; tests inject them. */
export interface AccessHost {
  platform: NodeJS.Platform;
  /** The SID of the user Cardea runs as (`whoami /user`). Windows only. */
  currentUserSid(): string;
  /** The security descriptor of each path as SDDL, in the same order (`Get-Acl`). Windows only. */
  readSddl(paths: readonly string[]): string[];
  /** Runs icacls with `args` and waits for it. Windows only. */
  icacls(args: readonly string[]): CommandResult;
}

/** SYSTEM and the local Administrators group: present on every per-user folder, like root on Unix. */
const SYSTEM_SID = 'S-1-5-18';
const ADMINISTRATORS_SID = 'S-1-5-32-544';
const COMMAND_TIMEOUT_MS = 20_000;

/** The SDDL short names of the principals a message may name, with what a person would call them. */
const ALIASES: Readonly<Record<string, { sid: string; name: string }>> = {
  SY: { sid: SYSTEM_SID, name: 'SYSTEM' },
  BA: { sid: ADMINISTRATORS_SID, name: 'Administrators' },
  WD: { sid: 'S-1-1-0', name: 'Everyone' },
  AU: { sid: 'S-1-5-11', name: 'Authenticated Users' },
  BU: { sid: 'S-1-5-32-545', name: 'Users' },
  BG: { sid: 'S-1-5-32-546', name: 'Guests' },
  AN: { sid: 'S-1-5-7', name: 'Anonymous' },
  IU: { sid: 'S-1-5-4', name: 'Interactive users' },
  NU: { sid: 'S-1-5-2', name: 'Network users' },
  CO: { sid: 'S-1-3-0', name: 'Creator Owner' },
  OW: { sid: 'S-1-3-4', name: 'Owner Rights' },
};
const NAMES_BY_SID = new Map(Object.values(ALIASES).map(({ sid, name }) => [sid, name]));

const systemFolder = (env: NodeJS.ProcessEnv): string =>
  win32.join(env.SystemRoot ?? env.windir ?? 'C:\\Windows', 'System32');

/** A Windows program from the system folder, never looked up on PATH. */
export function windowsTool(name: string, env: NodeJS.ProcessEnv = process.env): string {
  return name === 'powershell.exe'
    ? win32.join(systemFolder(env), 'WindowsPowerShell', 'v1.0', name)
    : win32.join(systemFolder(env), name);
}

function run(file: string, args: readonly string[], env?: NodeJS.ProcessEnv): CommandResult {
  const result = spawnSync(file, [...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: COMMAND_TIMEOUT_MS,
    ...(env === undefined ? {} : { env }),
  });
  if (result.error !== undefined) return { status: null, output: result.error.message };
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() };
}

// The paths travel in an environment variable as JSON, never inside the command text, so no path can be read
// as PowerShell code.
const SDDL_SCRIPT =
  "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; " +
  'foreach ($p in @($env:CARDEA_ACCESS_PATHS | ConvertFrom-Json)) { (Get-Acl -LiteralPath $p).Sddl }';

let cachedSid: string | undefined;

/** The machine's own commands, for `platform` (the running one by default). */
export function defaultAccessHost(platform: NodeJS.Platform = process.platform): AccessHost {
  return {
    platform,
    currentUserSid() {
      if (cachedSid !== undefined) return cachedSid;
      const answer = run(windowsTool('whoami.exe'), ['/user', '/fo', 'csv', '/nh']);
      const sid = answer.status === 0 ? /"(S-1-[0-9-]+)"\s*$/.exec(answer.output)?.[1] : undefined;
      if (sid === undefined) {
        throw new Error(
          `Windows did not say which user Cardea runs as (whoami /user: ${answer.output || 'no answer'})`,
        );
      }
      cachedSid = sid;
      return sid;
    },
    readSddl(paths) {
      if (paths.length === 0) return [];
      const answer = run(windowsTool('powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', SDDL_SCRIPT], {
        ...process.env,
        CARDEA_ACCESS_PATHS: JSON.stringify(paths),
      });
      const lines = answer.output.split(/\r?\n/).filter((line) => line.trim() !== '');
      if (answer.status !== 0 || lines.length !== paths.length) {
        throw new Error(`Windows did not report who may open ${paths.join(', ')} (${answer.output || 'no answer'})`);
      }
      return lines.map((line) => line.trim());
    },
    icacls: (args) => run(windowsTool('icacls.exe'), args),
  };
}

/** One entry of an access list, as SDDL writes it: `(type;flags;rights;object;inherited object;sid)`. */
interface Ace {
  type: string;
  flags: string;
  sid: string;
}

/** The owner and the access list of an SDDL string; `dacl` is `null` for a NULL DACL, undefined when absent. */
function parseSddl(sddl: string): { owner?: string; dacl?: Ace[] | null } {
  const sections = new Map<string, string>();
  let depth = 0;
  let key: string | undefined;
  let start = 0;
  for (let i = 0; i < sddl.length; i++) {
    const ch = sddl[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0 && sddl[i + 1] === ':' && 'OGDS'.includes(ch as string)) {
      if (key !== undefined) sections.set(key, sddl.slice(start, i));
      key = ch;
      start = i + 2;
      i++;
    }
  }
  if (key !== undefined) sections.set(key, sddl.slice(start));
  const owner = sections.get('O');
  const d = sections.get('D');
  if (d === undefined) return { owner };
  if (d.startsWith('NO_ACCESS_CONTROL')) return { owner, dacl: null };
  const dacl = [...d.matchAll(/\(([^)]*)\)/g)].map((match) => {
    const parts = (match[1] as string).split(';');
    return { type: parts[0] ?? '', flags: parts[1] ?? '', sid: parts[5] ?? '' };
  });
  return { owner, dacl };
}

const sidOf = (value: string): string => ALIASES[value]?.sid ?? value;
const nameOf = (sid: string): string => NAMES_BY_SID.get(sid) ?? sid;
const ALLOW_TYPES = new Set(['A', 'OA', 'XA', 'ZA']);
const DENY_TYPES = new Set(['D', 'OD', 'XD']);

export type AccessVerdict = { ok: true } | { ok: false; why: string };

/**
 * Whether the access list in `sddl` keeps the object private to `userSid`: every entry that allows anything,
 * and applies to the object itself, names the user, SYSTEM or Administrators. A missing or NULL access list lets
 * everyone in, and an entry of a type this check does not know is refused. With `requireOwner`, the owner must be
 * the user too (as the uid check does on Unix).
 */
export function sddlVerdict(sddl: string, userSid: string, opts: { requireOwner?: boolean } = {}): AccessVerdict {
  const { owner, dacl } = parseSddl(sddl);
  if (opts.requireOwner) {
    if (owner === undefined) return { ok: false, why: 'Windows did not report its owner' };
    if (sidOf(owner) !== userSid) {
      return { ok: false, why: `it is owned by ${nameOf(sidOf(owner))}, not by the current user (${userSid})` };
    }
  }
  if (dacl === undefined) return { ok: false, why: 'it has no access list, so anyone may open it' };
  if (dacl === null) return { ok: false, why: 'its access list is empty (NULL), so anyone may open it' };
  const allowed = new Set([userSid, SYSTEM_SID, ADMINISTRATORS_SID]);
  for (const ace of dacl) {
    if (DENY_TYPES.has(ace.type)) continue;
    if (!ALLOW_TYPES.has(ace.type))
      return { ok: false, why: `its access list has an entry Cardea does not know (${ace.type})` };
    // An inherit-only entry applies to what is created inside, never to the object itself; each child is checked alone.
    if (ace.flags.includes('IO')) continue;
    const sid = sidOf(ace.sid);
    if (!allowed.has(sid)) return { ok: false, why: `${nameOf(sid)} may open it` };
  }
  return { ok: true };
}

/** The command that gives `path` the private access list, for a message a person can follow. */
export function icaclsFix(path: string, userSid: string, kind: 'file' | 'directory'): string {
  return `icacls "${path}" ${grantArgs(userSid, kind).join(' ')}`;
}

function grantArgs(userSid: string, kind: 'file' | 'directory'): string[] {
  const rights = kind === 'directory' ? '(OI)(CI)F' : 'F';
  return ['/inheritance:r', '/grant:r', ...[userSid, SYSTEM_SID, ADMINISTRATORS_SID].map((sid) => `*${sid}:${rights}`)];
}

/**
 * Checks each path's access list in one call to Windows and returns a verdict per path, in order. Throws, with
 * a plain message, when Windows cannot say; a caller treats that as a refusal.
 */
export function checkAccess(
  paths: readonly string[],
  host: AccessHost,
  opts: { requireOwner?: boolean } = {},
): AccessVerdict[] {
  if (paths.length === 0) return [];
  const userSid = host.currentUserSid();
  return host.readSddl(paths).map((sddl) => sddlVerdict(sddl, userSid, opts));
}

/**
 * On Windows, replaces the access list of `path` (just created by Cardea) with one that lets in only the
 * current user, SYSTEM and Administrators, inheritance off, and reads it back. Throws when icacls fails or
 * the result is not private, so a home is never left open without an error. Does nothing elsewhere, where
 * the mode given at creation already makes it private.
 */
export function makePrivate(path: string, kind: 'file' | 'directory', host: AccessHost = defaultAccessHost()): void {
  if (host.platform !== 'win32') return;
  const userSid = host.currentUserSid();
  const answer = host.icacls([path, ...grantArgs(userSid, kind), '/q']);
  if (answer.status !== 0) {
    throw new Error(
      `Windows refused to make ${path} private to this user (icacls: ${answer.output || `exit ${answer.status}`}).`,
    );
  }
  const [verdict] = checkAccess([path], host);
  if (verdict !== undefined && !verdict.ok) {
    throw new Error(`${path} is still not private after icacls: ${verdict.why}.`);
  }
}

/** An error with the code `ELOOP`, as the open would throw for a link with `O_NOFOLLOW`. */
function loopError(path: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(`ELOOP: too many symbolic links encountered, open '${path}'`);
  error.code = 'ELOOP';
  error.path = path;
  return error;
}

/**
 * `openSync(path, flags | O_NOFOLLOW, mode)`. Where the system has no `O_NOFOLLOW` (Windows, where
 * `constants.O_NOFOLLOW` is undefined and `undefined | flags` silently drops it), a link at `path` is refused
 * with `lstat` before the open instead, with the same `ELOOP` error, so callers handle both alike.
 * `noFollow` is injectable for tests.
 */
export function openNoFollow(
  path: string,
  flags: number,
  mode?: number,
  noFollow: number | undefined = constants.O_NOFOLLOW,
): number {
  if (noFollow === undefined) {
    let link = false;
    try {
      link = lstatSync(path).isSymbolicLink();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (link) throw loopError(path);
    return openSync(path, flags, mode);
  }
  return openSync(path, flags | noFollow, mode);
}
