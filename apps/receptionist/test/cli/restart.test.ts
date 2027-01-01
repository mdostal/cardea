// How `cardea start` restarts on a new install, by what runs it (PANT-3605).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EXIT_RESTART, type RestartIo, restartOnNewProgram } from '../../src/cli/restart.js';
import { LAUNCH_AGENT_LABEL, macAgent, userService } from '../../src/service-manager/index.js';
import type { HostResult } from '../../src/where/host.js';
import { asLine } from '../support/service-words.js';

/** How a stand-in's answers name the two commands to the agent: by the words they begin with. */
const BOOTSTRAP = asLine(macAgent.bootstrap('', '').slice(0, 2));
const KICKSTART = asLine(macAgent.kickstart('').slice(0, 2));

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
  const file = join(dir, `${LAUNCH_AGENT_LABEL}.plist`);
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
    const t = setup({ launchAgent: agent, answers: { [BOOTSTRAP]: 0 } });
    await restartOnNewProgram(t.io);
    expect(t.ran).toEqual([asLine(macAgent.bootstrap('gui/501', agent))]);
    expect(t.events).toEqual(['close', 'exit 0']);
    expect(t.output()).toContain('this window can be closed');
  });

  it('kicks an agent that is already loaded', async () => {
    const agent = agentFile();
    const t = setup({ launchAgent: agent, answers: { [KICKSTART]: 0 } });
    await restartOnNewProgram(t.io);
    expect(t.ran).toEqual([macAgent.bootstrap('gui/501', agent), macAgent.kickstart('gui/501')].map(asLine));
    expect(t.events).toEqual(['close', 'exit 0']);
  });

  it('PANT-3711: hands over in the background session when the agent is marked for it', async () => {
    const agent = agentFile();
    writeFileSync(agent, '<key>LimitLoadToSessionType</key><string>Background</string>');
    const t = setup({ launchAgent: agent, answers: { [BOOTSTRAP]: 0 } });
    await restartOnNewProgram(t.io);
    expect(t.ran).toEqual([asLine(macAgent.bootstrap('user/501', agent))]);
  });

  it('starts again in the window when the agent does not start', async () => {
    const t = setup({ launchAgent: agentFile() });
    await restartOnNewProgram(t.io);
    expect(t.events).toEqual(['close', 'again', 'exit 3']);
  });

  it('starts again in the window with no agent and no user service', async () => {
    const t = setup({ platform: 'linux' });
    await restartOnNewProgram(t.io);
    // The process looks up its own unit first (PANT-3662), then asks whether it is that unit's main process.
    expect(t.ran[0]).toContain('/cgroup');
    expect(t.ran[1]).toBe(asLine(userService.mainPid('cardea.service')));
    expect(t.events).toEqual(['close', 'again', 'exit 3']);
    expect(t.output()).toContain('starts again here');
  });
});
