// PANT-3724: a child's whole tree is stopped through its process group on Linux and macOS, and with taskkill /T
// on Windows. The platform and taskkill are injected, so this runs on Linux with no network.
import { spawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { signalTree, type TaskkillResult, TREE_SPAWN, type TreeHost, taskkillPath } from '../../src/process/tree.js';

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A program that starts a child of its own, prints that child's pid and then stays. */
const PARENT = [
  "const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
  'console.log(child.pid);',
  'setInterval(() => {}, 1000);',
].join('\n');

function windows(answers: TaskkillResult[]): { host: TreeHost; calls: string[][]; groups: unknown[] } {
  const calls: string[][] = [];
  const groups: unknown[] = [];
  const host: TreeHost = {
    platform: 'win32',
    killGroup: (pid, signal) => void groups.push([pid, signal]),
    taskkill: (args) => {
      calls.push([...args]);
      return answers.shift() ?? { status: 0, output: '' };
    },
  };
  return { host, calls, groups };
}

const REFUSED = { status: 1, output: 'ERROR: The process with PID 4242 could only be terminated forcefully.' };
const NOT_FOUND = { status: 128, output: 'ERROR: The process "4242" not found.' };

describe('PANT-3724 stopping a child tree', () => {
  it.each(['linux', 'darwin'] as const)('on %s it signals the process group, as before', (platform) => {
    const groups: unknown[] = [];
    const taskkill = vi.fn();
    const host: TreeHost = { platform, killGroup: (pid, signal) => void groups.push([pid, signal]), taskkill };
    signalTree(4242, 'SIGTERM', host);
    signalTree(4242, 'SIGKILL', host);
    expect(groups).toEqual([
      [4242, 'SIGTERM'],
      [4242, 'SIGKILL'],
    ]);
    expect(taskkill).not.toHaveBeenCalled();
  });

  it('on POSIX a group already gone is fine, and any other error is thrown', () => {
    const fail = (code: string): TreeHost => ({
      platform: 'linux',
      killGroup: () => {
        throw Object.assign(new Error(code), { code });
      },
      taskkill: vi.fn(),
    });
    expect(() => signalTree(1, 'SIGTERM', fail('ESRCH'))).not.toThrow();
    expect(() => signalTree(1, 'SIGTERM', fail('EPERM'))).toThrow('EPERM');
  });

  it('on Windows SIGTERM asks the tree politely first, and that is all when it is accepted', () => {
    const { host, calls, groups } = windows([{ status: 0, output: 'SUCCESS' }]);
    signalTree(4242, 'SIGTERM', host);
    expect(calls).toEqual([['/PID', '4242', '/T']]);
    expect(groups).toEqual([]);
  });

  it('on Windows a refused polite request ends the tree at once', () => {
    const { host, calls } = windows([REFUSED, { status: 0, output: 'SUCCESS' }]);
    signalTree(4242, 'SIGTERM', host);
    expect(calls).toEqual([
      ['/PID', '4242', '/T'],
      ['/PID', '4242', '/T', '/F'],
    ]);
  });

  it('on Windows SIGKILL ends the tree with /F', () => {
    const { host, calls } = windows([]);
    signalTree(4242, 'SIGKILL', host);
    expect(calls).toEqual([['/PID', '4242', '/T', '/F']]);
  });

  it('on Windows a tree already gone is fine', () => {
    expect(() => signalTree(4242, 'SIGTERM', windows([NOT_FOUND]).host)).not.toThrow();
    expect(() => signalTree(4242, 'SIGKILL', windows([NOT_FOUND]).host)).not.toThrow();
  });

  it('on Windows a tree taskkill cannot stop fails with a message naming the process, never silently', () => {
    const denied = { status: 1, output: 'ERROR: The process with PID 4242 could not be terminated. Access is denied.' };
    expect(() => signalTree(4242, 'SIGTERM', windows([REFUSED, denied]).host)).toThrow(
      'taskkill could not stop process 4242 and the processes it started (status 1): ERROR: The process with PID 4242 could not be terminated. Access is denied.',
    );
    expect(() => signalTree(4242, 'SIGKILL', windows([{ status: null, output: 'spawnSync ENOENT' }]).host)).toThrow(
      'taskkill could not stop process 4242 and the processes it started: spawnSync ENOENT',
    );
  });

  it('runs taskkill from the Windows system folder, never from PATH', () => {
    expect(taskkillPath({ SystemRoot: 'D:\\Win', PATH: 'C:\\evil' })).toBe('D:\\Win\\System32\\taskkill.exe');
    expect(taskkillPath({})).toBe('C:\\Windows\\System32\\taskkill.exe');
  });

  it('children start in their own group with no console window', () => {
    expect(TREE_SPAWN).toEqual({ detached: true, windowsHide: true });
  });

  it('a child and its grandchild on Windows are stopped through taskkill /T', async () => {
    const calls: string[][] = [];
    // Stands in for taskkill: it ends the tree the way /T does, here through the group of the fake child.
    const host: TreeHost = {
      platform: 'win32',
      killGroup: () => {
        throw new Error('no process group on Windows');
      },
      taskkill: (args) => {
        calls.push([...args]);
        if (!args.includes('/F')) return REFUSED;
        process.kill(-Number(args[1]), 'SIGKILL');
        return { status: 0, output: 'SUCCESS' };
      },
    };
    const child = spawn(process.execPath, ['-e', PARENT], { ...TREE_SPAWN, stdio: ['ignore', 'pipe', 'ignore'] });
    const pid = child.pid as number;
    const grandchild = Number(
      await new Promise<string>((done) => child.stdout.once('data', (text) => done(String(text)))),
    );
    expect(isAlive(grandchild)).toBe(true);

    // Asked first; the stand-in refuses that, as a console program without a window does, and the tree is then ended.
    signalTree(pid, 'SIGTERM', host);

    await vi.waitFor(() => expect(isAlive(grandchild)).toBe(false), { timeout: 2_000 });
    await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: 2_000 });
    expect(calls).toEqual([
      ['/PID', String(pid), '/T'],
      ['/PID', String(pid), '/T', '/F'],
    ]);
  });
});
