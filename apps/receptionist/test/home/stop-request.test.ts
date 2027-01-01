// PANT-3724: on Windows `cardea stop` asks the service to close through a request in the home, because Windows has
// no SIGTERM. The platform is injected, so every case runs on Linux.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { removeRunFile, writeRunFile } from '../../src/home/run-file.js';
import {
  requestStop,
  STOP_REQUEST_FILE,
  stopElsewhereMessage,
  stopOnRequest,
  writeStopRequest,
} from '../../src/home/stop-request.js';
import { FIRST_SERVICE_UNIT, macAgent, stopByHand } from '../../src/service-manager/index.js';
import { cardeaWith } from '../cli/helpers.js';

let home: HomePath;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cardea-stop-')) as HomePath;
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const until = async (done: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

describe('the service watching for a request', () => {
  it('does nothing on Linux and macOS, which stop on SIGTERM as before', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      let stopped = false;
      expect(stopOnRequest(home, { platform, pid: 42, onStop: () => (stopped = true) })).toBeUndefined();
      writeStopRequest(home, 42);
      expect(stopped).toBe(false);
    }
  });

  it('on Windows stops once a request names its own process, and deletes the request', async () => {
    let stops = 0;
    const cancel = stopOnRequest(home, { platform: 'win32', pid: 42, onStop: () => stops++, intervalMs: 5 });
    writeStopRequest(home, 41);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(stops).toBe(0);
    writeStopRequest(home, 42);
    await until(() => stops > 0);
    expect(existsSync(join(home, STOP_REQUEST_FILE))).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(stops).toBe(1);
    cancel?.();
  });

  it('deletes a request left for an earlier service, and ignores an unreadable one', async () => {
    writeStopRequest(home, 7);
    let stops = 0;
    const cancel = stopOnRequest(home, { platform: 'win32', pid: 42, onStop: () => stops++, intervalMs: 5 });
    expect(existsSync(join(home, STOP_REQUEST_FILE))).toBe(false);
    writeFileSync(join(home, STOP_REQUEST_FILE), 'not json');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(stops).toBe(0);
    cancel?.();
  });

  it('stops looking once cancelled', async () => {
    let stops = 0;
    const cancel = stopOnRequest(home, { platform: 'win32', pid: 42, onStop: () => stops++, intervalMs: 5 });
    cancel?.();
    writeStopRequest(home, 42);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(stops).toBe(0);
  });
});

describe('cardea stop', () => {
  const service = { pid: process.pid, operatorUrl: 'http://127.0.0.1:7300' };

  it('refuses on Linux and macOS with how the service stops there, and writes nothing', async () => {
    writeRunFile(home, service);
    await expect(requestStop(home, { platform: 'linux' })).rejects.toThrow(
      'cardea stop is for Windows. On this computer Cardea stops on a signal: press Ctrl+C in the window it runs in, ' +
        `or, when it runs as a systemd user service, run \`${stopByHand(FIRST_SERVICE_UNIT)}\`.`,
    );
    await expect(requestStop(home, { platform: 'darwin' })).rejects.toThrow(macAgent.stopByHand());
    expect(existsSync(join(home, STOP_REQUEST_FILE))).toBe(false);
  });

  it('says so when no service runs on the home', async () => {
    await expect(requestStop(home, { platform: 'win32' })).rejects.toThrow(
      'No Cardea service is running on this home, so there is nothing to stop.',
    );
  });

  it('on Windows asks the running service to stop and reports it once the service has closed', async () => {
    writeRunFile(home, service);
    // The service side: what cli/main.ts wires on Windows, closing removes the run file.
    const cancel = stopOnRequest(home, {
      platform: 'win32',
      pid: process.pid,
      onStop: () => removeRunFile(home, process.pid),
      intervalMs: 5,
    });
    await expect(requestStop(home, { platform: 'win32', pollMs: 5 })).resolves.toBe('Cardea stopped.\n');
    cancel?.();
  });

  it('fails with a plain message when the service has not closed in time', async () => {
    writeRunFile(home, service);
    let clock = 0;
    await expect(
      requestStop(home, {
        platform: 'win32',
        limitMs: 30_000,
        now: () => clock,
        sleep: async () => {
          clock += 10_000;
        },
      }),
    ).rejects.toThrow(`Cardea (process ${process.pid}) was asked to stop but is still running after 30 seconds.`);
  });

  it('the command refuses on Linux with exit code 1, never a silent pass', async () => {
    const run = await cardeaWith(
      { stopService: (at) => requestStop(at, { platform: 'linux' }) },
      { CARDEA_HOME: home },
      'stop',
      '--home',
      home,
    );
    expect(run.exitCode).toBe(1);
    expect(run.err).toContain('cardea stop is for Windows.');
    expect(run.out).toBe('');
    expect(stopElsewhereMessage('linux')).toContain(stopByHand(FIRST_SERVICE_UNIT));
  });
});
