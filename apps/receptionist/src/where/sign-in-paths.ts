// Where the Windows sign-in start of Cardea keeps its files (PANT-3728). Kept apart from where/sign-in-task.ts so
// home/resolve.ts can read the home a launcher runs without importing the task code (which imports resolve.ts).
//
// Every path here is a Windows path, built with `path.win32` whatever the host, so the tests on Linux see the
// literal Windows paths.
import { readFileSync } from 'node:fs';
import { win32 } from 'node:path';

/** The name of the first home's task and launcher; every other home's is `Cardea-<tag>`. */
export const FIRST_SIGN_IN_NAME = 'Cardea';
/** The folder under `%LOCALAPPDATA%` that holds each home's launcher for its sign-in task. */
export const LAUNCHER_FOLDER = 'Cardea Launcher';

/** An absolute Windows path in `value`, or undefined. */
function absolute(value: string | undefined): string | undefined {
  return value !== undefined && value !== '' && win32.isAbsolute(value) && /^[A-Za-z]:[\\/]/.test(value)
    ? value
    : undefined;
}

/** The Windows system folder (`%SystemRoot%\System32`), where schtasks and wscript are run from, never from PATH. */
export function system32(env: NodeJS.ProcessEnv): string {
  return win32.join(absolute(env.SystemRoot) ?? absolute(env.windir) ?? 'C:\\Windows', 'System32');
}

/** `%LOCALAPPDATA%`, else `%USERPROFILE%\AppData\Local`; undefined when neither is an absolute path. */
export function localAppData(env: NodeJS.ProcessEnv): string | undefined {
  const profile = absolute(env.USERPROFILE);
  return absolute(env.LOCALAPPDATA) ?? (profile === undefined ? undefined : win32.join(profile, 'AppData', 'Local'));
}

/** The user's own Startup folder (`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`), or undefined. */
export function startupFolder(env: NodeJS.ProcessEnv): string | undefined {
  const profile = absolute(env.USERPROFILE);
  const roaming =
    absolute(env.APPDATA) ?? (profile === undefined ? undefined : win32.join(profile, 'AppData', 'Roaming'));
  return roaming === undefined
    ? undefined
    : win32.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

/** The launcher the sign-in task named `name` runs, or undefined when `%LOCALAPPDATA%` is unknown. */
export function taskLauncherPath(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const local = localAppData(env);
  return local === undefined ? undefined : win32.join(local, LAUNCHER_FOLDER, `${name}.vbs`);
}

/** The launcher in the Startup folder, used when Windows does not let this user make a scheduled task. */
export function startupLauncherPath(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const folder = startupFolder(env);
  return folder === undefined ? undefined : win32.join(folder, `${name}.vbs`);
}

/** The value a launcher sets for `variable`, as it wrote it (`""` read back as `"`), or undefined. */
export function launcherValue(text: string, variable: string): string | undefined {
  const line = new RegExp(`^env\\("${variable}"\\) = "((?:[^"]|"")*)"\\r?$`, 'm').exec(text);
  return line?.[1]?.replace(/""/g, '"');
}

function readText(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * The home the first home's launcher runs (the task's first, then the Startup folder's), or undefined. A command
 * typed in a new window then works on the same home as the Cardea that starts at sign-in.
 */
export function signInHome(
  env: NodeJS.ProcessEnv,
  read: (path: string | undefined) => string | undefined = readText,
): string | undefined {
  for (const path of [taskLauncherPath(env, FIRST_SIGN_IN_NAME), startupLauncherPath(env, FIRST_SIGN_IN_NAME)]) {
    const text = read(path);
    const home = text === undefined ? undefined : launcherValue(text, 'CARDEA_HOME');
    if (home !== undefined && absolute(home) !== undefined) return home;
  }
  return undefined;
}
