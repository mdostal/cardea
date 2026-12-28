// A running Cardea restarts on the program scripts/install put in its place, never while something is
// live, and says what it waits for (PANT-3605).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { writeRunFile } from '../../src/home/run-file.js';
import {
  busyReason,
  INSTALL_STAMP,
  type InstallWatch,
  type LiveNow,
  readRestartPending,
  watchNewInstall,
} from '../../src/update/new-install.js';

const dirs: string[] = [];
const watches: InstallWatch[] = [];
afterEach(() => {
  for (const watch of watches.splice(0)) watch.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** A program folder as scripts/install leaves it, and the home of the service that runs from it. */
function installed(version: string) {
  const root = tmp('cardea-program-');
  mkdirSync(join(root, 'apps', 'receptionist'), { recursive: true });
  const put = (v: string, stamp: string) => {
    writeFileSync(join(root, 'apps', 'receptionist', 'package.json'), JSON.stringify({ version: v }));
    writeFileSync(join(root, INSTALL_STAMP), `${stamp}\n`);
  };
  put(version, 'first');
  const home = tmp('cardea-home-') as HomePath;
  writeRunFile(home, { pid: process.pid, operatorUrl: 'http://127.0.0.1:7300', restartsOnInstall: true });
  return { root, home, put };
}

function watch(root: string, home: HomePath, live: () => LiveNow) {
  const restarts: number[] = [];
  const warnings: string[] = [];
  const w = watchNewInstall({
    home,
    root,
    running: '1.0.0',
    live: async () => live(),
    restart: async () => {
      restarts.push(Date.now());
    },
    warn: (message) => warnings.push(message),
    intervalMs: 60_000,
  });
  if (w !== undefined) watches.push(w);
  return { w, restarts, warnings };
}

describe('a running Cardea and a new install', () => {
  it('does nothing while the program is the one it started from', async () => {
    const p = installed('1.0.0');
    const { w, restarts } = watch(p.root, p.home, () => ({ calls: 0, meetings: 0 }));
    expect(await w?.check()).toBe('same');
    expect(restarts).toEqual([]);
    expect(readRestartPending(p.home)).toBeUndefined();
  });

  it('restarts once when nothing is live', async () => {
    const p = installed('1.0.0');
    const { w, restarts } = watch(p.root, p.home, () => ({ calls: 0, meetings: 0 }));
    p.put('1.1.0', 'second');
    expect(await w?.check()).toBe('restarting');
    expect(await w?.check()).toBe('restarting');
    expect(restarts).toHaveLength(1);
    expect(readRestartPending(p.home)).toMatchObject({ running: '1.0.0', installed: '1.1.0' });
    expect(readRestartPending(p.home)?.reason).toBeUndefined();
  });

  it('waits while a call is live and says so, then restarts when it ends', async () => {
    const p = installed('1.0.0');
    let live: LiveNow = { calls: 1, meetings: 0 };
    const { w, restarts } = watch(p.root, p.home, () => live);
    p.put('1.1.0', 'second');
    expect(await w?.check()).toBe('waiting');
    expect(restarts).toEqual([]);
    expect(readRestartPending(p.home)).toMatchObject({ installed: '1.1.0', reason: '1 call is live' });
    live = { calls: 0, meetings: 1 };
    expect(await w?.check()).toBe('waiting');
    expect(readRestartPending(p.home)?.reason).toBe('a meeting is in progress');
    live = { calls: 0, meetings: 0 };
    expect(await w?.check()).toBe('restarting');
    expect(restarts).toHaveLength(1);
  });

  it('waits when what is live cannot be read', async () => {
    const p = installed('1.0.0');
    const { w, restarts, warnings } = watch(p.root, p.home, () => {
      throw new Error('no answer');
    });
    p.put('1.1.0', 'second');
    expect(await w?.check()).toBe('waiting');
    expect(restarts).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(readRestartPending(p.home)?.reason).toBe('what is live could not be read');
  });

  it('does not take a program half swapped in, with no stamp yet, for a new one', async () => {
    const p = installed('1.0.0');
    const { w } = watch(p.root, p.home, () => ({ calls: 0, meetings: 0 }));
    rmSync(join(p.root, INSTALL_STAMP));
    expect(await w?.check()).toBe('same');
  });

  it('never watches a developer checkout', () => {
    const p = installed('1.0.0');
    mkdirSync(join(p.root, '.git'));
    expect(watch(p.root, p.home, () => ({ calls: 0, meetings: 0 })).w).toBeUndefined();
  });

  it('ignores a notice left by a service that is gone, and removes its own when it stops', async () => {
    const p = installed('1.0.0');
    const { w } = watch(p.root, p.home, () => ({ calls: 2, meetings: 0 }));
    p.put('1.1.0', 'second');
    await w?.check();
    expect(readRestartPending(p.home)?.reason).toBe('2 calls are live');
    // Another process runs the home now.
    writeRunFile(p.home, { pid: process.pid + 100_000, operatorUrl: 'http://127.0.0.1:7300' });
    expect(readRestartPending(p.home)).toBeUndefined();
    writeRunFile(p.home, { pid: process.pid, operatorUrl: 'http://127.0.0.1:7300' });
    w?.stop();
    expect(readRestartPending(p.home)).toBeUndefined();
  });
});

it('names what is live', () => {
  expect(busyReason({ calls: 0, meetings: 0 })).toBeUndefined();
  expect(busyReason({ calls: 3, meetings: 1 })).toBe('3 calls are live');
  expect(busyReason({ calls: 0, meetings: 2 })).toBe('2 meetings are in progress');
});
