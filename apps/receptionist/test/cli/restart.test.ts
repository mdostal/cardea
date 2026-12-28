// How `cardea start` restarts on a new install, by what runs it (PANT-3605).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EXIT_RESTART, type RestartIo, restartOnNewProgram } from '../../src/cli/restart.js';
import type { HostResult } from '../../src/where/host.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(over: Partial<RestartIo> & { answers?: Record<string, number> } = {}) {
  const ran: string[] = [];
  const events: string[] = [];
  let output = '';
  const io: RestartIo = {
    env: {},
    platform: 'darwin',
    shell: {
      where: 'this machine',
      async run(argv): Promise<HostResult> {
        const line = argv.join(' ');
        ran.push(line);
        const code = Object.entries(over.answers ?? {}).find(([prefix]) => line.startsWith(prefix))?.[1] ?? 1;
        return { code, stdout: '', stderr: '' };
      },
    },
    close: async () => {
      events.push('close');
    },
    write: (text) => {
      output += text;
    },
    exit: (code) => {
      events.push(`exit ${code}`);
    },
    runAgain: async () => {
      events.push('again');
      return 3;
    },
    launchAgent: join(tmpdir(), 'cardea-no-such-agent.plist'),
    uid: 501,
    ...over,
  };
  return { io, ran, events, output: () => output };
}

function agentFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-agent-'));
  dirs.push(dir);
  const file = join(dir, 'local.cardea.plist');
  writeFileSync(file, '<plist/>');
  return file;
}

describe('restart on a new install', () => {
  it('under the launchd agent, exits so the agent starts the new program', async () => {
    const t = setup({ env: { CARDEA_SUPERVISOR: 'launchd' } });
    await restartOnNewProgram(t.io);
    expect(t.events).toEqual(['close', `exit ${EXIT_RESTART}`]);
    expect(t.ran).toEqual([]);
  });

  it('from a terminal on macOS, hands over to the agent so the window can be closed', async () => {
    const agent = agentFile();
    const t = setup({ launchAgent: agent, answers: { 'launchctl bootstrap': 0 } });
    await restartOnNewProgram(t.io);
    expect(t.ran).toEqual([`launchctl bootstrap gui/501 ${agent}`]);
    expect(t.events).toEqual(['close', 'exit 0']);
    expect(t.output()).toContain('this window can be closed');
  });

  it('kicks an agent that is already loaded', async () => {
    const agent = agentFile();
    const t = setup({ launchAgent: agent, answers: { 'launchctl kickstart': 0 } });
    await restartOnNewProgram(t.io);
    expect(t.ran).toEqual([`launchctl bootstrap gui/501 ${agent}`, 'launchctl kickstart gui/501/local.cardea']);
    expect(t.events).toEqual(['close', 'exit 0']);
  });

  it('PANT-3711: hands over in the background session when the agent is marked for it', async () => {
    const agent = agentFile();
    writeFileSync(agent, '<key>LimitLoadToSessionType</key><string>Background</string>');
    const t = setup({ launchAgent: agent, answers: { 'launchctl bootstrap': 0 } });
    await restartOnNewProgram(t.io);
    expect(t.ran).toEqual([`launchctl bootstrap user/501 ${agent}`]);
  });

  it('starts again in the window when the agent does not start', async () => {
    const t = setup({ launchAgent: agentFile() });
    await restartOnNewProgram(t.io);
    expect(t.events).toEqual(['close', 'again', 'exit 3']);
  });

  it('starts again in the window with no agent and no systemd service', async () => {
    const t = setup({ platform: 'linux' });
    await restartOnNewProgram(t.io);
    // The process looks up its own unit first (PANT-3662), then asks whether it is that unit's main process.
    expect(t.ran[0]).toContain('/cgroup');
    expect(t.ran[1]).toContain('systemctl --user show');
    expect(t.events).toEqual(['close', 'again', 'exit 3']);
    expect(t.output()).toContain('starts again here');
  });
});

// PANT-3728: on Windows, under the sign-in task or the Startup launcher; the platform is injected, so this runs here.
describe('restart on a new install on Windows', () => {
  const base = {
    SystemRoot: 'C:\\Windows',
    CARDEA_SIGN_IN_NAME: 'Cardea',
    CARDEA_LAUNCHER: 'C:\\Users\\someone\\AppData\\Local\\Cardea Launcher\\Cardea.vbs',
  };

  function windows(env: NodeJS.ProcessEnv, runCode = 0) {
    const ran: string[] = [];
    const t = setup({
      platform: 'win32',
      env,
      runHidden: async (file, args) => {
        ran.push([file, ...args].join(' '));
        t.events.push('schtasks');
        return runCode;
      },
      launch: (file, args) => {
        ran.push(`launch ${[file, ...args].join(' ')}`);
        t.events.push('launch');
      },
    });
    return { ...t, hidden: ran };
  }

  it('under the scheduled task, closes, asks the task for a new instance and exits 0, with no shell', async () => {
    const t = windows({ ...base, CARDEA_SUPERVISOR: 'taskscheduler' });
    await restartOnNewProgram(t.io);
    expect(t.events).toEqual(['close', 'schtasks', 'exit 0']);
    expect(t.hidden).toEqual(['C:\\Windows\\System32\\schtasks.exe /Run /TN Cardea']);
    expect(t.ran).toEqual([]);
    expect(t.output()).toContain('the task Cardea starts it again');
  });

  it('when the task does not run, starts its launcher again with no window', async () => {
    const t = windows({ ...base, CARDEA_SUPERVISOR: 'taskscheduler' }, 1);
    await restartOnNewProgram(t.io);
    expect(t.events).toEqual(['close', 'schtasks', 'launch', 'exit 0']);
    expect(t.hidden[1]).toBe(`launch C:\\Windows\\System32\\wscript.exe //B //NoLogo ${base.CARDEA_LAUNCHER}`);
  });

  it('never runs a task name that is not one Cardea writes', async () => {
    const t = windows({ ...base, CARDEA_SUPERVISOR: 'taskscheduler', CARDEA_SIGN_IN_NAME: 'Other & calc' });
    await restartOnNewProgram(t.io);
    expect(t.events).toEqual(['close', 'launch', 'exit 0']);
  });

  it('under the Startup launcher, starts the launcher again and exits 0', async () => {
    const t = windows({ ...base, CARDEA_SUPERVISOR: 'startup' });
    await restartOnNewProgram(t.io);
    expect(t.events).toEqual(['close', 'launch', 'exit 0']);
    expect(t.ran).toEqual([]);
  });

  it('with no launcher it can trust, says so plainly and exits for a restart, never pretending', async () => {
    const t = windows({ SystemRoot: 'C:\\Windows', CARDEA_SUPERVISOR: 'startup', CARDEA_LAUNCHER: 'relative.vbs' });
    await restartOnNewProgram(t.io);
    expect(t.events).toEqual(['close', `exit ${EXIT_RESTART}`]);
    expect(t.output()).toContain('nothing here could start it again');
  });

  it('started by hand in a window on Windows, runs the command again there as before', async () => {
    const t = windows({ SystemRoot: 'C:\\Windows' });
    await restartOnNewProgram(t.io);
    expect(t.events).toEqual(['close', 'again', 'exit 3']);
    expect(t.hidden).toEqual([]);
  });
});
