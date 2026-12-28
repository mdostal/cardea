// How `cardea start` restarts on the program scripts/install put in its place (PANT-3605). The service
// decides when (update/new-install.ts); this decides how, by what runs it:
//
// - this machine's `cardea.service` under systemd: systemd restarts it;
// - the launchd agent scripts/install writes on macOS (CARDEA_SUPERVISOR=launchd): the service exits
//   with EXIT_RESTART, and the agent, kept alive on a failed exit, starts the new program;
// - a terminal window on macOS with that agent written: the agent takes over, so Cardea keeps running
//   once the window closes;
// - the sign-in task on Windows (CARDEA_SUPERVISOR=taskscheduler, PANT-3728): the service asks the task for a new
//   instance, which Windows queues behind this one and starts as soon as it ends, then exits 0;
// - the launcher in the Startup folder on Windows (CARDEA_SUPERVISOR=startup): the service starts its launcher
//   again, with no window, then exits 0; the new one waits for the port this one gives up;
// - anything else: the same command runs again in this window, and this process waits for it.
//
// On Windows nothing here goes through a shell (`/bin/sh` is not there), and every program is run from the
// Windows system folder, never from PATH.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, win32 } from 'node:path';
import type { HostShell } from '../where/host.js';
import { selfRestart } from '../where/self-restart.js';
import { system32 } from '../where/sign-in-paths.js';

/** The label of the launchd agent scripts/install writes. */
export const LAUNCH_AGENT_LABEL = 'local.cardea';
/** The exit code that asks the launchd agent for a restart (EX_TEMPFAIL); a clean stop exits 0 and stays stopped. */
export const EXIT_RESTART = 75;

export interface RestartIo {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  shell: HostShell;
  /** Closes the running service. */
  close(): Promise<void>;
  write(text: string): void;
  exit(code: number): void;
  /** Runs this command again in this window and resolves with its exit code. */
  runAgain(): Promise<number>;
  /** Default: $HOME/Library/LaunchAgents/local.cardea.plist. */
  launchAgent?: string;
  uid?: number;
  /** Runs `file` with no shell and no window and resolves with its exit code; default `spawn` with `windowsHide`. */
  runHidden?(file: string, args: readonly string[]): Promise<number>;
  /** Starts `file` on its own with no window and does not wait; default a detached `spawn`. */
  launch?(file: string, args: readonly string[]): void;
}

/** A task name the sign-in task module writes (where/sign-in-task.ts): `Cardea` or `Cardea-<tag>`. */
const SIGN_IN_NAME = /^Cardea(-[a-z0-9-]+)?$/;

function runHidden(file: string, args: readonly string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(file, [...args], { windowsHide: true, stdio: 'ignore' });
    child.on('error', () => resolve(127));
    child.on('close', (code) => resolve(code ?? 1));
  });
}

function launch(file: string, args: readonly string[]): void {
  spawn(file, [...args], { detached: true, windowsHide: true, stdio: 'ignore' }).unref();
}

/** The launcher that started this process, when it is a plain absolute Windows path to a `.vbs` file. */
function ownLauncher(env: NodeJS.ProcessEnv): string | undefined {
  const file = env.CARDEA_LAUNCHER;
  return file !== undefined && /^[A-Za-z]:\\[^"\p{Cc}]*\.vbs$/iu.test(file) ? file : undefined;
}

/** On Windows, under the sign-in task or the Startup launcher: true once the next Cardea is on its way. */
async function restartOnWindows(io: RestartIo): Promise<boolean> {
  const supervisor = io.env.CARDEA_SUPERVISOR;
  if (supervisor !== 'taskscheduler' && supervisor !== 'startup') return false;
  const folder = system32(io.env);
  const wscript = win32.join(folder, 'wscript.exe');
  const launcher = ownLauncher(io.env);
  const name = io.env.CARDEA_SIGN_IN_NAME;
  await io.close();
  if (supervisor === 'taskscheduler' && name !== undefined && SIGN_IN_NAME.test(name)) {
    const schtasks = win32.join(folder, 'schtasks.exe');
    if ((await (io.runHidden ?? runHidden)(schtasks, ['/Run', '/TN', name])) === 0) {
      io.write(`A new version of Cardea is installed; the task ${name} starts it again.\n`);
      io.exit(0);
      return true;
    }
  }
  if (launcher !== undefined) {
    (io.launch ?? launch)(wscript, ['//B', '//NoLogo', launcher]);
    io.write('A new version of Cardea is installed; its launcher starts it again.\n');
    io.exit(0);
    return true;
  }
  io.write(
    'A new version of Cardea is installed, but nothing here could start it again; it starts at your next sign-in.\n',
  );
  io.exit(EXIT_RESTART);
  return true;
}

export function launchAgentPath(home: string = homedir()): string {
  return join(home, 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);
}

/** Restarts on the new program; returns once the restart is under way, or throws when it could not begin. */
export async function restartOnNewProgram(io: RestartIo): Promise<void> {
  if (io.platform === 'linux' && (await selfRestart(io.shell).restart())) return;
  if (io.platform === 'win32' && (await restartOnWindows(io))) return;

  if (io.env.CARDEA_SUPERVISOR === 'launchd') {
    await io.close();
    io.exit(EXIT_RESTART);
    return;
  }

  const agent = io.launchAgent ?? launchAgentPath();
  if (io.platform === 'darwin' && existsSync(agent)) {
    await io.close();
    // An agent installed with nobody signed in at the screen runs in the background session (scripts/install, PANT-3711).
    const session = /<string>Background<\/string>/.test(readFileSync(agent, 'utf8')) ? 'user' : 'gui';
    const domain = `${session}/${io.uid ?? process.getuid?.() ?? 0}`;
    const loaded = await io.shell.run(['launchctl', 'bootstrap', domain, agent], { timeoutMs: 15_000 });
    // Already loaded (it waited for the port this window held): start it now.
    const started =
      loaded.code === 0 ||
      (await io.shell.run(['launchctl', 'kickstart', `${domain}/${LAUNCH_AGENT_LABEL}`], { timeoutMs: 15_000 }))
        .code === 0;
    if (started) {
      io.write('\nA new version of Cardea is installed. It now runs in the background; this window can be closed.\n');
      io.exit(0);
      return;
    }
    io.write('\nA new version of Cardea is installed; the background agent did not start, so it starts here again.\n');
    io.exit(await io.runAgain());
    return;
  }

  await io.close();
  io.write('\nA new version of Cardea is installed; it starts again here.\n');
  io.exit(await io.runAgain());
}

/** Runs this process's command again with this window's input and output; Ctrl-C reaches the new one. */
export function runThisCommandAgain(): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { stdio: 'inherit' });
    // Ctrl-C reaches the whole window's process group; the new process stops on it and this one follows.
    process.on('SIGINT', () => {});
    const forward = (signal: NodeJS.Signals) => () => child.kill(signal);
    process.on('SIGTERM', forward('SIGTERM'));
    process.on('SIGHUP', forward('SIGHUP'));
    child.on('error', () => resolve(1));
    child.on('exit', (code, signal) => resolve(code ?? (signal === null ? 1 : 128)));
  });
}
