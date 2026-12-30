// PANT-4297: the load test for a small device. The sums, the limits and the reading of the machine on fixed input;
// the question whether a live call is up against a stand-in service that answers in the service's own frames; what a
// kill -9 leaves behind; and the script itself, stopped by a call on the live install.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { formatFrame, liveFrame } from '../../apps/receptionist/src/control/events-stream/frames.js';
import { findChrome, homesOf } from '../../scripts/load/chrome.mjs';
import { claim, onlyOne, Refused, startOwn, stillRunning, workFolder } from '../../scripts/load/claim.mjs';
import { gapsOf, type HeardCall, holesOf, percentile, soundOf, table } from '../../scripts/load/figures.mjs';
import { firstToBreak, idleThatFit, judge, STOP, stopFor } from '../../scripts/load/limits.mjs';
import { askLive, sessionsIn } from '../../scripts/load/live.mjs';
import { counter, diskOf, memory, parseStat, processOf, temperature } from '../../scripts/load/machine.mjs';

const script = fileURLToPath(new URL('../../scripts/load-test.mjs', import.meta.url));
const claimUrl = pathToFileURL(fileURLToPath(new URL('../../scripts/load/claim.mjs', import.meta.url))).href;

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-load-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function until(done: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error('waited too long');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe('which Chrome the meeting parts use', () => {
  const program = (file: string) => {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 });
    return file;
  };

  it('takes the one in a home of this account, also when that home is not the live one', () => {
    const dir = scratch();
    const units = join(dir, 'config', 'systemd', 'user');
    mkdirSync(units, { recursive: true });
    writeFileSync(join(units, 'cardea.service'), `[Service]\nEnvironment=CARDEA_HOME=${dir}/main\nExecStart=x\n`);
    writeFileSync(join(units, 'cardea-second-1.service'), `[Service]\nEnvironment="CARDEA_HOME=${dir}/a b"\n`);
    writeFileSync(join(units, 'cardea-update.service'), '[Service]\nExecStart=x\n');
    writeFileSync(join(units, 'other.service'), `[Service]\nEnvironment=CARDEA_HOME=${dir}/other\n`);
    const homes = homesOf(join(dir, 'config'));
    expect(homes.sort()).toEqual([`${dir}/a b`, `${dir}/main`]);
    const onPath = program(join(dir, 'bin', 'chromium'));
    expect(findChrome({ homes, path: join(dir, 'bin') })).toBe(onPath);
    const inHome = program(join(dir, 'main', 'chrome-stable', 'opt', 'google', 'chrome', 'chrome'));
    expect(findChrome({ homes, path: join(dir, 'bin') })).toBe(inHome);
    // The one that was named wins, and a wrong name is not replaced in silence.
    expect(findChrome({ given: onPath, homes })).toBe(onPath);
    expect(findChrome({ given: join(dir, 'nowhere'), homes, path: join(dir, 'bin') })).toBeUndefined();
  });

  it('finds none where nothing is installed', () => {
    expect(homesOf(join(scratch(), 'nothing'))).toEqual([]);
    expect(findChrome({})).toBeUndefined();
  });
});

const quiet = {
  processor_percent: 20,
  least_available_mb: 4000,
  swap_grown_mb: 0,
  hottest_c: 55,
  disk_busy_percent: 5,
};
const call = (over: Partial<HeardCall> = {}): HeardCall => ({
  turns: [600, 620, 640].map((delayMs) => ({ delayMs, lost: false, missingMs: 0 })),
  holes: [],
  lateSends: 0,
  droppedByCardea: false,
  ...over,
});
const heard = (calls: HeardCall[], gaps: number[] = []) => soundOf(calls, [{ frames: 1000, gaps }]);

describe('the sums', () => {
  it('takes percentiles by nearest rank, whatever the order', () => {
    const values = [50, 10, 40, 20, 30];
    expect([0, 0.5, 0.95, 1].map((share) => percentile(values, share))).toEqual([10, 30, 50, 50]);
    expect(percentile([], 0.5)).toBeUndefined();
    expect(values).toEqual([50, 10, 40, 20, 30]);
  });

  it('counts a pause in the stream only past 60 ms', () => {
    expect(gapsOf([0, 20, 80, 141, 161])).toEqual([61]);
    expect(gapsOf([])).toEqual([]);
  });

  it('hears a silence only when everything sent before has played', () => {
    // 1600 bytes are 200 ms: the second piece comes in time, the third 100 ms after the sound ran out.
    expect(
      holesOf([
        { at: 0, bytes: 1600 },
        { at: 150, bytes: 1600 },
        { at: 500, bytes: 1600 },
      ]),
    ).toEqual([100]);
  });

  it('puts the calls of a part together, lost ones included', () => {
    const sound = heard(
      [call(), call({ turns: [{ lost: true, missingMs: 2400 }], holes: [35], droppedByCardea: true })],
      [75],
    );
    expect(sound).toMatchObject({
      calls: 2,
      turns: 4,
      lost_turns: 1,
      dropped_calls: 1,
      first_reply_ms: { median: 620, p95: 640, worst: 640 },
      late_frames: 1,
      longest_gap_ms: 75,
      heard_silences: 1,
      missing_audio_ms: 2400,
    });
    expect(soundOf([], [])).toBeUndefined();
  });

  it('lines the table up', () => {
    expect(
      table([
        ['part', 'calls'],
        ['calls-1', 1],
      ]),
    ).toBe('part     calls\n-------  -----\ncalls-1      1');
  });
});

describe('the limits', () => {
  it('stops on little memory, heat and a full disk, and not on a reading that is missing', () => {
    expect(
      stopFor({ availableMb: STOP.availableMb, temperatureC: STOP.temperatureC - 1, freeDiskGb: 2 }),
    ).toBeUndefined();
    expect(stopFor({})).toBeUndefined();
    expect(stopFor({ availableMb: 699 })).toContain('memory');
    expect(stopFor({ temperatureC: 80 })).toContain('hot');
    expect(stopFor({ freeDiskGb: 1.9 })).toContain('disk');
  });

  it('says fine, slower and too much, with the reasons', () => {
    const one = { sound: heard([call()]) };
    expect(judge({ ...one, machine: quiet }, one)).toEqual({ verdict: 'fine', reasons: [] });
    const later = { sound: heard([call({ turns: [{ delayMs: 800, lost: false, missingMs: 0 }] })]), machine: quiet };
    expect(judge(later).verdict).toBe('fine');
    expect(judge(later, one)).toMatchObject({
      verdict: 'slower',
      reasons: [{ text: '180 ms slower than one call alone' }],
    });
    expect(judge({ ...one, machine: { ...quiet, least_available_mb: 800 } })).toMatchObject({
      verdict: 'too much',
      reasons: [{ kind: 'memory' }],
    });
    expect(judge({ machine: { ...quiet, throttled: true } }).verdict).toBe('slower');
    // Calls that were never taken are no silent success.
    const refused = heard([call({ turns: [], droppedByCardea: true, problem: 'the call was not taken' })]);
    expect(judge({ sound: refused, machine: quiet })).toMatchObject({ verdict: 'too much' });
  });

  it('judges a call beside a build by the call, not by the processor the build takes', () => {
    const busy = { sound: heard([call()]), machine: { ...quiet, processor_percent: 100, disk_busy_percent: 95 } };
    expect(judge(busy).verdict).toBe('too much');
    expect(judge({ ...busy, job: 'build' }).verdict).toBe('fine');
  });

  it('names what gave way first, and how many idle installs fit', () => {
    const fine = { name: 'calls-1', ...judge({ machine: quiet }) };
    const hot = { name: 'calls-4', ...judge({ machine: { ...quiet, hottest_c: 77 } }) };
    expect(firstToBreak([fine])).toBe('Nothing gave way in the parts that ran.');
    expect(firstToBreak([fine, hot])).toBe('First to give way: heat, in the part "calls-4" (77 °C).');
    expect(idleThatFit(6500, 250)).toBe(20);
    expect(idleThatFit(1000, 250)).toBe(0);
  });
});

describe('the machine', () => {
  it('reads memory, heat, the disk and a process with a strange name', () => {
    const root = scratch();
    const file = (path: string, text: string) => {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    file('proc/meminfo', 'MemTotal: 8192 kB\nMemAvailable: 2048 kB\nSwapTotal: 4096 kB\nSwapFree: 1024 kB\n');
    file('sys/class/thermal/thermal_zone0/type', 'wifi\n');
    file('sys/class/thermal/thermal_zone0/temp', '90000\n');
    file('sys/class/thermal/thermal_zone1/type', 'cpu-thermal\n');
    file('sys/class/thermal/thermal_zone1/temp', '61500\n');
    file('proc/diskstats', ' 179 0 mmcblk0 1 2 3 4 5 6 100 8 0 250 9 0 0\n');
    expect(memory(root)).toEqual({ totalMb: 8, availableMb: 2, swapUsedMb: 3 });
    expect(temperature(root)).toBe(61.5);
    expect(temperature(join(root, 'proc'))).toBeUndefined();
    expect(diskOf('mmcblk0', root)).toMatchObject({ written: 51_200, busyMs: 250 });
    expect(parseStat(`42 (a) b) S 7 1 1 0 -1 0 0 0 0 0 11 22 0 0 20 0 1 0 98765 0`)).toEqual({
      pid: 42,
      ppid: 7,
      start: 98765,
      ticks: 33,
      state: 'S',
    });
  });

  it('keeps what a process used after it ended', () => {
    const used = counter();
    used.add([{ key: 'a', value: 100 }]);
    used.add([
      { key: 'a', value: 130 },
      { key: 'b', value: 5 },
    ]);
    used.add([{ key: 'b', value: 9 }]);
    expect(used.total()).toBe(39);
  });
});

/** A home of a live install, with a service that answers the event stream as the real one does. */
async function liveInstall() {
  const state = { sessions: [] as string[], silent: false, asked: 0, stranger: 0 };
  const server = createServer((req, res) => {
    if (req.headers.authorization !== 'Bearer live-token' || req.url !== '/api/v1/events/stream?receptionists=all') {
      state.stranger++;
      res.writeHead(401).end();
      return;
    }
    state.asked++;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (state.silent) return res.flushHeaders();
    // A caller may say anything, also the words this looks for.
    const party = 'event: live\ndata: {"receptionists":{}}\n\n';
    const event = { seq: 1, type: 'turn', at: '2026-01-01T00:00:00Z', sessionId: 's', data: {}, untrusted: { party } };
    res.write(formatFrame(event, { run: 'r', receptionist: 'desk' }));
    res.write(liveFrame('r', { desk: { seq: 1, sessions: state.sessions }, second: { seq: 0, sessions: [] } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const home = scratch();
  const { port } = server.address() as AddressInfo;
  writeFileSync(
    join(home, 'service.json'),
    JSON.stringify({ pid: process.pid, operator_url: `http://127.0.0.1:${port}` }),
  );
  writeFileSync(join(home, 'secrets.env'), 'OTHER=1\nCARDEA_OPERATOR_TOKEN=live-token\n');
  return { home, state };
}

describe('the live install', () => {
  it('is quiet, busy or unknown, and what a caller says decides nothing', async () => {
    const { home, state } = await liveInstall();
    expect(await askLive(home)).toEqual({ state: 'quiet' });
    state.sessions = ['s'];
    expect(await askLive(home)).toEqual({ state: 'busy' });
    state.silent = true;
    expect(await askLive(home, 200)).toMatchObject({ state: 'unknown' });
    expect(sessionsIn('event: live\ndata: {"run":"r","recep')).toBeUndefined();
  });

  it('is unknown without a service, a token or a home', async () => {
    const { home } = await liveInstall();
    writeFileSync(join(home, 'secrets.env'), '');
    expect(await askLive(home)).toMatchObject({ state: 'unknown' });
    expect(await askLive(join(home, 'nothing'))).toMatchObject({ state: 'unknown' });
  });
});

describe.runIf(process.platform === 'linux')('what a run owns', () => {
  const env = { PATH: process.env.PATH };

  it('finds what a kill -9 left by its own record, and nothing else', async () => {
    const work = workFolder(join(scratch(), 'work'));
    // A stand-in for the load test: it claims the folder, starts a process that starts another, and waits.
    const holder = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const { claim, startOwn } = await import(${JSON.stringify(claimUrl)});
         const run = await claim(${JSON.stringify(work)});
         startOwn(run, '/bin/sh', ['-c', 'sleep 300 & wait'], { env: process.env, log: run.folder + '/log' });
         setInterval(() => {}, 1000);`,
      ],
      { env, stdio: 'ignore' },
    );
    cleanups.push(() => holder.kill('SIGKILL'));
    const pids = join(work, 'pids');
    await until(() => existsSync(pids) && stillRunning(pids).length === 2);
    const left = stillRunning(pids);
    await expect(claim(work)).rejects.toThrow('Another load test is running');

    // A process of somebody else whose number stands in the record with another start time.
    const stranger = spawn('sleep', ['300'], { stdio: 'ignore' });
    cleanups.push(() => stranger.kill('SIGKILL'));
    appendFileSync(pids, `${stranger.pid} (sleep) S 0${' 0'.repeat(17)} 1\n`);
    const kept = join(work, 'run-ffffff');
    mkdirSync(kept);
    writeFileSync(join(kept, 'mine'), '');

    holder.kill('SIGKILL');
    await once(holder, 'exit');
    expect(left.every((row) => processOf(row.pid)?.start === row.start)).toBe(true);

    const said: string[] = [];
    const run = await claim(work, (text) => said.push(text));
    expect(said).toEqual(['Cleared what an earlier run left behind (2 processes).']);
    expect(left.some((row) => processOf(row.pid)?.start === row.start)).toBe(false);
    expect(stranger.exitCode ?? stranger.signalCode).toBeNull();
    expect(existsSync(join(kept, 'mine'))).toBe(true);
    await run.release();
    expect(readdirSync(work).sort()).toEqual(['cardea-load-test.txt', 'run-ffffff']);
  });

  it('ends what it started and deletes only a folder with its mark', async () => {
    const work = workFolder(join(scratch(), 'work'));
    const run = await claim(work);
    const own = startOwn(run, 'sleep', ['300'], { env, log: join(run.folder, 'log') });
    await until(() => stillRunning(run.pidsFile).length === 1);
    expect(readFileSync(`/proc/${own.pid}/oom_score_adj`, 'utf8').trim()).toBe('1000');
    writeFileSync(join(run.folder, '.cardea-load-test'), 'another\n');
    await expect(run.release()).rejects.toThrow('was not deleted');
    expect(own.over() || processOf(own.pid) === undefined).toBe(true);
    expect(existsSync(run.folder)).toBe(true);
  });

  it('refuses a folder of somebody else, and one that overlaps the live home', () => {
    const dir = scratch();
    writeFileSync(join(dir, 'mine'), '');
    expect(() => workFolder(dir)).toThrow(Refused);
    const home = scratch();
    expect(() => workFolder(join(home, 'load', 'test'), home)).toThrow('overlap');
    expect(() => workFolder(join(home, '..'), home)).toThrow('overlap');
    expect(readdirSync(home)).toEqual([]);
  });

  it('lets one run go on at a time', async () => {
    const name = `cardea-load-test-${process.pid}`;
    const first = await onlyOne(name);
    expect(first).toBeDefined();
    expect(await onlyOne(name)).toBeUndefined();
    await new Promise((resolve) => first?.close(resolve));
    const again = await onlyOne(name);
    expect(again).toBeDefined();
    again?.close();
  });
});

describe.runIf(process.platform === 'linux')('the script', () => {
  it('does not start without a word about the live install, or when it cannot be asked', async () => {
    const run = (...args: string[]) =>
      new Promise<{ code: unknown; text: string }>((done) =>
        execFile(process.execPath, [script, ...args], (error, out, err) =>
          done({ code: error?.code ?? 0, text: out + err }),
        ),
      );
    expect(await run('--only', 'idle')).toMatchObject({ code: 2, text: expect.stringContaining('--live-home') });
    expect(await run('--only', 'nothing', '--no-live-home')).toMatchObject({ code: 2 });
    const work = join(scratch(), 'work');
    const unknown = await run('--only', 'idle', '--work', work, '--live-home', scratch());
    expect(unknown).toMatchObject({ code: 3, text: expect.stringContaining('not known whether a call is up') });
    expect(readdirSync(work).sort()).toEqual(['cardea-load-test.txt', 'results']);
  });

  it('stops everything when a call comes in on the live install, and never writes there', async () => {
    const { home, state } = await liveInstall();
    const before = readdirSync(home).map((name) => [name, readFileSync(join(home, name), 'utf8')]);
    const work = join(scratch(), 'work');
    const child = spawn(process.execPath, [script, '--only', 'idle', '--work', work, '--live-home', home], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    cleanups.push(() => child.kill('SIGTERM'));
    let text = '';
    child.stdout.on('data', (chunk) => {
      text += chunk;
    });
    const pids = join(work, 'pids');
    // The stand-ins and `cardea init` of the first throwaway install.
    await until(() => existsSync(pids) && stillRunning(pids).length >= 2, 60_000);
    const running = stillRunning(pids);
    state.sessions = ['a-call'];
    const [code] = await once(child, 'exit');
    expect(text).toContain('Stopped early: the live install has a call or a meeting going on.');
    expect(code).toBe(3);
    expect(running.some((row) => processOf(row.pid)?.start === row.start)).toBe(false);
    expect(readdirSync(work).sort()).toEqual(['cardea-load-test.txt', 'results']);
    expect(readdirSync(home).map((name) => [name, readFileSync(join(home, name), 'utf8')])).toEqual(before);
    expect(state.stranger).toBe(0);
  });
});
