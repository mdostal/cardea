// How `cardea start` restarts on the program scripts/install put in its place (PANT-3605). The service
// decides when (update/new-install.ts); this decides how, by what runs it:
//
// - this machine's `cardea.service` under the user's service manager: the manager restarts it;
// - the start-at-login agent scripts/install writes on macOS (CARDEA_SUPERVISOR=launchd): the service
//   exits with EXIT_RESTART, and the agent, kept alive on a failed exit, starts the new program;
// - a terminal window on macOS with that agent written: the agent takes over, so Cardea keeps running
//   once the window closes;
// - anything else: the same command runs again in this window, and this process waits for it.
//
// The agent's label, its file and the commands to it are in ../service-manager/mac-agent.ts.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { launchAgentPath, macAgent } from '../service-manager/index.js';
import type { HostShell } from '../where/host.js';
import { selfRestart } from '../where/self-restart.js';

export { LAUNCH_AGENT_LABEL, launchAgentPath } from '../service-manager/index.js';

/** The exit code that asks the start-at-login agent for a restart (EX_TEMPFAIL); a clean stop exits 0 and stays stopped. */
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
  /** The agent's file; default `launchAgentPath()`, in the user's own Library folder. */
  launchAgent?: string;
  uid?: number;
}

/** Restarts on the new program; returns once the restart is under way, or throws when it could not begin. */
export async function restartOnNewProgram(io: RestartIo): Promise<void> {
  if (io.platform === 'linux' && (await selfRestart(io.shell).restart())) return;

  if (io.env.CARDEA_SUPERVISOR === 'launchd') {
    await io.close();
    io.exit(EXIT_RESTART);
    return;
  }

  const agent = io.launchAgent ?? launchAgentPath();
  if (io.platform === 'darwin' && existsSync(agent)) {
    await io.close();
    // An agent installed with nobody signed in at the screen runs in the background session (scripts/install, PANT-3711).
    const domain = macAgent.domain(readFileSync(agent, 'utf8'), io.uid ?? process.getuid?.() ?? 0);
    const loaded = await io.shell.run(macAgent.bootstrap(domain, agent), { timeoutMs: 15_000 });
    // Already loaded (it waited for the port this window held): start it now.
    const started =
      loaded.code === 0 || (await io.shell.run(macAgent.kickstart(domain), { timeoutMs: 15_000 })).code === 0;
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
