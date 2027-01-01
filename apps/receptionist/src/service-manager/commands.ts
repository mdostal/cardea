// Every command Cardea gives the user's service manager, as a named builder. A builder returns an argument
// list for a process call, never a string for a shell, except where an update writes a script that runs on
// the host (userServiceLine). No other source file spells these commands; tests ask the builders too, and
// test/service-manager/commands.test.ts pins the exact text of each one once.
//
// All of it is the signed-in user's own: `--user` on every call, files below the user's config folder.

const MANAGER = 'systemctl';
const USER = [MANAGER, '--user'] as const;

/** Commands to the user's service manager about one unit, or about the manager itself. */
export const userService = {
  /** Answers only where the user has a service manager. */
  showEnvironment: (): string[] => [...USER, 'show-environment'],
  /** Reads the unit files again after one was written or removed. */
  reload: (): string[] => [...USER, 'daemon-reload'],
  enable: (unit: string): string[] => [...USER, 'enable', unit],
  enableNow: (unit: string): string[] => [...USER, 'enable', '--now', unit],
  disableNow: (unit: string): string[] => [...USER, 'disable', '--now', unit],
  start: (unit: string): string[] => [...USER, 'start', unit],
  stop: (unit: string): string[] => [...USER, 'stop', unit],
  restart: (unit: string): string[] => [...USER, 'restart', unit],
  /** Asks for a restart and returns at once: the caller is the service that is restarted. */
  restartSoon: (unit: string): string[] => [...USER, '--no-block', 'restart', unit],
  isActive: (unit: string): string[] => [...USER, 'is-active', unit],
  isEnabled: (unit: string): string[] => [...USER, 'is-enabled', unit],
  /** Prints the process id of the unit's main process. */
  mainPid: (unit: string): string[] => [...USER, 'show', '--property=MainPID', '--value', unit],
} as const;

/** What a person types to stop the service by hand, for a hint. */
export const stopByHand = (unit: string): string => userService.stop(unit).join(' ');

/**
 * The same commands as one line of shell each, for the scripts an update runs on the host (update/target.ts).
 * `unit` is one of Cardea's own unit names, never text from outside.
 */
export const userServiceLine = {
  reload: (): string => userService.reload().join(' '),
  start: (unit: string): string => userService.start(unit).join(' '),
  stop: (unit: string): string => userService.stop(unit).join(' '),
  /** True while the unit runs or is on its way up. */
  runs: (unit: string): string => `${userService.isActive(unit).join(' ')} | grep -Eqx 'active|activating|reloading'`,
  /** Prints `systemd=yes` where the user has a service manager, else `systemd=no` (where/move.ts reads it). */
  probe: (): string =>
    `if ${userService.showEnvironment().join(' ')} >/dev/null 2>&1; then echo systemd=yes; else echo systemd=no; fi`,
} as const;

/** Answers of `userService.isEnabled` that mean the unit file is there; the first three start it with the user's manager. */
const ENABLED = new Set(['enabled', 'enabled-runtime', 'generated']);
const PRESENT = new Set([...ENABLED, 'disabled', 'static', 'linked', 'linked-runtime', 'indirect', 'transient']);
/** Whether an `isEnabled` answer means the unit starts with the user's manager. */
export const startsWithManager = (answer: string): boolean => ENABLED.has(answer.trim());
/** Whether an `isEnabled` answer means the unit file exists. */
export const unitFilePresent = (answer: string): boolean => PRESENT.has(answer.trim());

/** The shell snippet that names the user's config folder, then the file `$1` below it. */
// biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template.
export const CONFIG_FILE = 'f="${XDG_CONFIG_HOME:-$HOME/.config}/$1"';

const onConfigFile = (script: string, relativePath: string): string[] => [
  'sh',
  '-c',
  `${CONFIG_FILE}; ${script}`,
  'sh',
  relativePath,
];

/** Writes standard input to a file below the user's config folder, readable by the user alone. */
export const writeConfigFile = (relativePath: string): string[] =>
  onConfigFile('umask 077; mkdir -p "$(dirname "$f")" && cat > "$f"', relativePath);
/** Succeeds when that file exists. */
export const hasConfigFile = (relativePath: string): string[] => onConfigFile('test -f "$f"', relativePath);
/** Prints that file, or nothing when it is not there. */
export const readConfigFile = (relativePath: string): string[] =>
  onConfigFile('if [ -f "$f" ]; then cat "$f"; fi', relativePath);
/** Deletes that file. */
export const removeConfigFile = (relativePath: string): string[] => onConfigFile('rm -f "$f"', relativePath);
/** Deletes a timer file and the service file of the same name beside it. */
export const removeTimerFiles = (timerPath: string): string[] =>
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template.
  onConfigFile('rm -f "$f" "${f%.timer}.service"', timerPath);

/** The marker line before each file in the listing of `listUnitFiles`. */
export const UNIT_FILE_MARK = '==> cardea-unit-file ';
const LIST_UNIT_FILES = [
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template.
  'd="${XDG_CONFIG_HOME:-$HOME/.config}"',
  'for f in "$d"/systemd/user/cardea*.service "$d"/containers/systemd/cardea*.container; do',
  `  if [ -f "$f" ]; then printf '\\n%s%s\\n' '${UNIT_FILE_MARK}' "\${f#"$d"/}"; cat "$f"; fi`,
  'done',
].join('\n');
/** Prints every Cardea unit file of the user, each after a `UNIT_FILE_MARK` line with its path. */
export const listUnitFiles = (): string[] => ['sh', '-c', LIST_UNIT_FILES];

/** Prints `yes` when the user's services start at boot without a login. */
export const lingerState = (): string[] => ['sh', '-c', 'loginctl show-user "$(id -un)" --property=Linger --value'];

/**
 * A short-lived unit of its own that waits until process `pid` is gone and then starts `unit`: it makes sure
 * Cardea starts again after a command that had to stop it, however that command ended.
 */
export function startAgainWhenGone(unit: string, pid: number, stamp: number): string[] {
  // Written out, with no `$`: the service manager would fill those in itself.
  const wait = `while kill -0 ${pid} 2>/dev/null; do sleep 1; done; exec ${userService.start(unit).join(' ')}`;
  return [
    'systemd-run',
    '--user',
    '--collect',
    '--quiet',
    `--unit=${unit.replace(/\.service$/, '')}-starts-again-${pid}-${stamp}`,
    ...['sh', '-c', wait],
  ];
}

/** Why Cardea cannot run as a service on a host, after the host's name. */
export const NO_USER_MANAGER =
  'has no systemd user manager (systemctl --user does not answer); Cardea runs as a systemd user service or a Podman container started by one';

/** The line that says what to do when the user's services wait for a login. The one command here that needs an administrator is typed by the person, never run by Cardea. */
export function lingerNote(where: string): string {
  return `On ${where} the user's services start at the first login, not at boot: run sudo loginctl enable-linger "$(id -un)" there once so Cardea starts at boot.`;
}
