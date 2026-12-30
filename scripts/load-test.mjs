#!/usr/bin/env node
// How much a small device carries (PANT-4297): idle installs, calls at once, a meeting beside calls, and what gives
// way first. Made for a Raspberry Pi 5 that answers real calls, so run it at night. docs/install-server.md says how to
// read the result.
//
//   node scripts/load-test.mjs --live-home <path>        beside a live install, which is only read
//   node scripts/load-test.mjs --no-live-home            on a machine that answers no real calls
//     --only idle,calls-4     just these parts (--list names them)
//     --seconds 60            how long each part measures, 5 to 90 (default 50)
//     --work <folder>         where the throwaway installs and the results go; on the disk the homes are on
//                             (default: cardea-load-test in the cache folder of this account)
//     --chrome <path>         the Chrome or Chromium for the meeting parts
//
// It works from any built program folder, on Linux, without root. It runs real `cardea start` processes of that
// folder on homes it makes itself, on ports the system hands out. The phone company, the listening, the text model
// and the voice are stand-ins on this machine (scripts/load/world.mjs): nothing is dialled and nothing is paid for.
//
// It stops by itself, all at once, when the live install has a call or a meeting or cannot be asked, and at the
// limits of scripts/load/limits.mjs. What it starts runs at normal processor and disk priority, or the figures would
// be too kind; what makes the live install win is that stop, and that the system is told to end the test's processes
// first when memory runs out (oom_score_adj). Exit codes: 0 done, 1 failed, 2 refused, 3 stopped by itself, 130 Ctrl-C.
import { accessSync, constants, cpSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, loadavg } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claim, endAll, onlyOne, Refused, startOwn, workFolder } from './load/claim.mjs';
import { percentile, STAND_IN_MS, soundOf, table } from './load/figures.mjs';
import { bareEnv, CALLS_PER_INSTALL, CLI, ROOT, SLUG, startInstall, tail } from './load/install.mjs';
import { busyBefore, firstToBreak, idleThatFit, JUDGE, judge, STOP, stopFor } from './load/limits.mjs';
import { askLive } from './load/live.mjs';
import * as machine from './load/machine.mjs';

const PARTS = [
  { name: 'idle', about: 'installs running, nobody calls', installs: 2 },
  { name: 'calls-1', about: 'one call', calls: 1 },
  { name: 'calls-2', about: 'two calls at once', calls: 2 },
  { name: 'calls-4', about: 'four calls at once', calls: 4 },
  { name: 'calls-8', about: 'eight calls at once', calls: 8 },
  { name: 'meeting', about: 'one meeting in Chrome', meetings: 1 },
  { name: 'meeting-call', about: 'one meeting and one call', meetings: 1, calls: 1 },
  { name: 'meetings-2', about: 'two meetings', meetings: 2 },
  { name: 'build-call', about: 'one call while a program is built', calls: 1, job: 'build' },
  { name: 'backup-call', about: 'one call while a backup runs', calls: 1, job: 'backup' },
];

const TSC = join(ROOT, 'node_modules/typescript/bin/tsc');

const say = (text) => console.log(text);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (value, digits = 0) => (value === undefined ? undefined : Number(value.toFixed(digits)));
const round1 = (value) => round(value, 1);

function refuse(message) {
  console.error(message);
  process.exit(2);
}

function options(args) {
  const chosen = { seconds: 50, parts: PARTS };
  const value = (name) => {
    const next = args.shift();
    if (next === undefined || next.startsWith('--')) refuse(`${name} needs a value.`);
    return next;
  };
  while (args.length > 0) {
    const name = args.shift();
    if (name === '--live-home') chosen.liveHome = value(name);
    else if (name === '--no-live-home') chosen.noLive = true;
    else if (name === '--work') chosen.work = value(name);
    else if (name === '--chrome') chosen.chrome = value(name);
    else if (name === '--seconds') chosen.seconds = Number(value(name));
    else if (name === '--only') {
      const names = value(name).split(',');
      const strange = names.find((one) => !PARTS.some((part) => part.name === one));
      if (strange !== undefined)
        refuse(`There is no part "${strange}". The parts: ${PARTS.map((part) => part.name).join(', ')}.`);
      chosen.parts = PARTS.filter((part) => names.includes(part.name));
    } else if (name === '--list') {
      for (const part of PARTS) say(`${part.name.padEnd(14)}${part.about}`);
      process.exit(0);
    } else refuse(`Unknown option ${name}. The head of ${fileURLToPath(import.meta.url)} lists them.`);
  }
  if (!Number.isFinite(chosen.seconds) || chosen.seconds < 5 || chosen.seconds > 90) refuse('--seconds takes 5 to 90.');
  if ((chosen.liveHome === undefined) === (chosen.noLive === undefined))
    refuse(
      'Name the install that answers real calls with --live-home <path>, or say --no-live-home when there is none on this machine.',
    );
  return chosen;
}

function findChrome(given) {
  const names = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser'];
  const files = given
    ? [given]
    : (process.env.PATH ?? '').split(delimiter).flatMap((dir) => names.map((name) => join(dir, name)));
  return files.find((file) => {
    try {
      accessSync(file, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

if (process.platform !== 'linux') refuse('The load test reads /proc and works on Linux only.');
const opts = options(process.argv.slice(2));
try {
  accessSync(CLI);
} catch {
  refuse(`${CLI} is missing: run this from a built Cardea program folder (npm run build).`);
}

// ---- The run, and everything that can end it early ----------------------------------------------

let run;
let stopping;
let halt = () => {};
const halted = new Promise((_resolve, reject) => {
  halt = (reason, code) => {
    if (stopping) return;
    stopping = { reason, code };
    // Every process at once, before anything else is thought about.
    if (run) void endAll(run.pidsFile).catch(() => {});
    reject(new Error(reason));
  };
});
halted.catch(() => {});
/** Waits for `work`, or for the run to be stopped, whichever is first. */
const unlessHalted = (work) => Promise.race([work, halted]);

for (const [signal, code] of [
  ['SIGINT', 130],
  ['SIGTERM', 143],
  ['SIGHUP', 129],
])
  process.on(signal, () => halt(`it was ended by hand (${signal})`, code));

const lock = await onlyOne();
if (lock === undefined) refuse('Another load test is running on this machine; wait for it or stop it first.');

async function claimed() {
  try {
    const cache = process.env.XDG_CACHE_HOME || join(homedir(), '.cache');
    const work = workFolder(opts.work ?? join(cache, 'cardea-load-test'), opts.liveHome);
    return { work, run: await claim(work, say) };
  } catch (error) {
    if (error instanceof Refused || error.code) refuse(error.message);
    throw error;
  }
}
const taken = await claimed();
const { work } = taken;
run = taken.run;
mkdirSync(join(work, 'results'), { recursive: true });
const resultFile = join(work, 'results', `${new Date().toISOString().replace(/[:.]/g, '-')}.json`);

/** Starts a process this run answers for, unless the run is being stopped. */
function spawnOwn(command, args, options) {
  if (stopping) throw new Error(stopping.reason);
  return startOwn(run, command, args, options);
}

async function askedLive() {
  if (opts.liveHome === undefined) return;
  const { state, why } = await askLive(opts.liveHome);
  if (state === 'busy') return 'the live install has a call or a meeting going on';
  if (state === 'unknown') return `it is not known whether a call is up: ${why}`;
}

const looks = () => ({
  availableMb: machine.memory().availableMb,
  temperatureC: machine.temperature(),
  freeDiskGb: machine.freeDiskGb(work),
});

/** Asks the live install every 2 s, and looks at the machine every second, until the run ends. */
function watch() {
  let asking = false;
  const live = setInterval(async () => {
    if (asking) return;
    asking = true;
    const problem = await askedLive();
    asking = false;
    if (problem) halt(problem, 3);
  }, STOP.askLiveEveryMs);
  const limits = setInterval(() => {
    const problem = stopFor(looks());
    if (problem) halt(problem, 3);
  }, 1000);
  return () => {
    clearInterval(live);
    clearInterval(limits);
  };
}

// ---- What a part needs --------------------------------------------------------------------------

const installs = [];
let made = 0;
let world;
let named = 0;

async function startWorld() {
  const own = spawnOwn(process.execPath, [join(ROOT, 'scripts/load/world.mjs')], {
    env: bareEnv(run.folder),
    log: join(run.folder, 'world.log'),
    talk: true,
  });
  const asked = new Map();
  let n = 0;
  const port = await new Promise((resolve, reject) => {
    own.child.on('message', (message) => {
      if (message.ready) return resolve(message.ready);
      const waiting = asked.get(message.n);
      asked.delete(message.n);
      if (message.error) waiting?.reject(new Error(message.error));
      else waiting?.resolve(message.value);
    });
    own.exited.then(() => {
      const gone = new Error(`the stand-ins ended by themselves:\n${tail(own.log)}`);
      reject(gone);
      for (const one of asked.values()) one.reject(gone);
    });
  });
  return {
    pid: own.pid,
    url: `http://127.0.0.1:${port}`,
    ask: (message) =>
      new Promise((resolve, reject) => {
        asked.set(++n, { resolve, reject });
        own.child.send({ n, ...message }, (error) => error && reject(error));
      }),
  };
}

async function upTo(count) {
  while (installs.length < count) {
    const index = made++;
    say(`Setting up throwaway install ${index + 1} …`);
    installs.push(
      await startInstall({ folder: join(run.folder, `install-${index + 1}`), index, world, spawnOwn, log: say }),
    );
  }
}

/** What Chrome adds to its folder for temporary files before the name of its socket ends. */
const CHROME_SOCKET = '/org.chromium.Chromium.XXXXXX/SingletonSocket'.length;

async function openMeeting(chrome) {
  const dir = join(run.folder, `m${++named}`);
  const room = 107 - join(dir, 'tmp').length - CHROME_SOCKET;
  if (room < 0) throw new Error(`the path of --work is ${-room} characters too long for Chrome; name a shorter one`);
  mkdirSync(join(dir, 'person'), { recursive: true });
  mkdirSync(join(dir, 'tmp'));
  const own = spawnOwn(process.execPath, [join(ROOT, 'scripts/load/seat.mjs'), dir, chrome], {
    env: bareEnv(dir),
    log: join(dir, 'seat.log'),
    talk: true,
  });
  await new Promise((resolve, reject) => {
    own.child.once('message', resolve);
    own.exited.then(() => reject(new Error(`the meeting page did not open:\n${tail(own.log)}`)));
  });
  return { ...own, dir };
}

/** Something heavy that repeats until it is told to stop: a program build or a backup. */
function startJob(kind) {
  let stopped = false;
  const job = { pids: [], rounds: 0, failed: undefined, stop: () => (stopped = true) };
  const folder = join(run.folder, `${kind}-${++named}`);
  mkdirSync(folder);
  const log = join(run.folder, `${kind}.log`);
  let once;
  if (kind === 'build') {
    // `npm ci` would download, so the TypeScript build of a copy of the sources stands in for an update.
    for (const file of ['tsconfig.base.json', 'package.json']) cpSync(join(ROOT, file), join(folder, file));
    for (const part of ['packages/conversation', 'apps/receptionist'])
      for (const item of ['src', 'package.json', 'tsconfig.json'])
        cpSync(join(ROOT, part, item), join(folder, part, item), { recursive: true });
    symlinkSync(join(ROOT, 'node_modules'), join(folder, 'node_modules'));
    once = () =>
      spawnOwn(process.execPath, [TSC, '-b', '--force', 'packages/conversation', 'apps/receptionist'], {
        env: bareEnv(run.folder),
        log,
        cwd: folder,
      });
  } else {
    // The backup command of the first throwaway install, over and over: its database is small, so it is the steady
    // starting, copying and writing that is measured, not the size of a real one.
    once = (turn) => {
      rmSync(join(folder, `copy-${turn - 1}`), { recursive: true, force: true });
      const to = join(folder, `copy-${turn}`);
      return spawnOwn(process.execPath, [CLI, 'receptionist', 'backup', SLUG, '--to', to, '--yes'], {
        env: installs[0].env,
        log,
      });
    };
  }
  job.done = (async () => {
    while (!stopped && !stopping) {
      const own = once(job.rounds);
      job.pids = [own.pid];
      const code = await own.exited;
      if (stopped || stopping) return;
      if (code !== 0) {
        job.failed = `the ${kind} ended with code ${code}:\n${tail(log, 600)}`;
        return;
      }
      job.rounds++;
    }
  })();
  return job;
}

async function end(processes) {
  for (const own of processes) {
    for (const row of machine.treeOf(machine.processes(), [own.pid]).reverse()) {
      try {
        process.kill(row.pid, 'SIGKILL');
      } catch {
        // Gone meanwhile.
      }
    }
    await own.exited;
  }
}

// ---- Measuring ------------------------------------------------------------------------------------

/** Watches the machine and the named groups of processes for `seconds`. */
async function measure(seconds, groups) {
  const tick = machine.ticksPerSecond();
  const device = machine.deviceOf(run.folder);
  const cpu = {};
  const memories = {};
  const written = machine.counter();
  const seen = { available: [], temperature: [], swap: [], load: [] };
  let slowedDown;
  let looked = 0;
  const look = () => {
    const processes = machine.processes();
    for (const [name, pids] of Object.entries(groups())) {
      const rows = machine.treeOf(processes, pids);
      run.note(rows);
      cpu[name] ??= machine.counter();
      cpu[name].add(rows.map((row) => ({ key: `${row.pid}:${row.start}`, value: row.ticks })));
      if (name === 'cardea')
        written.add(rows.map((row) => ({ key: `${row.pid}:${row.start}`, value: machine.writtenBy(row.pid) })));
      // Adding up shared pages is slow, so not every second.
      if (looked % 5 === 1) {
        memories[name] ??= [];
        memories[name].push(rows.reduce((sum, row) => sum + machine.pssMb(row.pid), 0));
      }
    }
    const { availableMb, swapUsedMb } = machine.memory();
    seen.available.push(availableMb);
    seen.swap.push(swapUsedMb);
    seen.temperature.push(machine.temperature());
    seen.load.push(loadavg()[0]);
    if (looked % 5 === 0)
      void machine.throttled().then((found) => (slowedDown = found?.now || !slowedDown ? found : slowedDown));
    looked++;
  };
  look();
  const began = performance.now();
  const before = { cpu: machine.processor(), disk: device && machine.diskOf(device) };
  while (performance.now() - began < seconds * 1000) {
    await wait(Math.min(1000, Math.max(0, seconds * 1000 - (performance.now() - began))));
    look();
  }
  const spent = (performance.now() - began) / 1000;
  const after = { cpu: machine.processor(), disk: device && machine.diskOf(device) };
  const temperatures = seen.temperature.filter((value) => value !== undefined);
  const each = (values) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
  return {
    seconds: round1(spent),
    processor_percent: round(
      (100 * (after.cpu.busy - before.cpu.busy)) / Math.max(1, after.cpu.total - before.cpu.total),
    ),
    /** In percent of one core. */
    processor_by_group: each(
      Object.fromEntries(Object.entries(cpu).map(([name, one]) => [name, round((100 * one.total()) / tick / spent)])),
    ),
    memory_mb_by_group: each(
      Object.fromEntries(Object.entries(memories).map(([name, one]) => [name, round(percentile(one, 0.5))])),
    ),
    least_available_mb: round(Math.min(...seen.available)),
    swap_used_mb: round(seen.swap.at(-1)),
    swap_grown_mb: Math.max(0, round(seen.swap.at(-1) - seen.swap[0])),
    ...(temperatures.length > 0 ? { hottest_c: round1(Math.max(...temperatures)) } : {}),
    ...(slowedDown ? { throttled: slowedDown.now, throttled_raw: slowedDown.raw } : {}),
    load: round1(seen.load.at(-1)),
    cardea_written_mb: round1(written.total() / 1024 / 1024),
    ...(before.disk && after.disk
      ? {
          disk: device,
          disk_written_mb: round1((after.disk.written - before.disk.written) / 1024 / 1024),
          disk_busy_percent: Math.min(100, round((after.disk.busyMs - before.disk.busyMs) / 10 / spent)),
        }
      : {}),
  };
}
/** One part. What goes wrong in it is written down with it, and the next part still runs; a stop ends the run. */
async function runPart(part) {
  try {
    return await partOf(part);
  } catch (error) {
    if (stopping) throw error;
    const dead = installs.filter((one) => one.service.over());
    for (const one of dead) installs.splice(installs.indexOf(one), 1);
    return { name: part.name, about: part.about, not_run: error.message.trim(), failed: true };
  }
}

async function partOf(part) {
  const problem = (await askedLive()) ?? stopFor(looks());
  if (problem) {
    halt(problem, 3);
    return unlessHalted(halted);
  }
  const chrome = part.meetings ? findChrome(opts.chrome) : undefined;
  if (part.meetings && !chrome)
    return { name: part.name, not_run: 'no Chrome or Chromium was found; name one with --chrome' };
  // A release brings its compiled program, and with it no compiler (scripts/prebuilt.mjs).
  if (part.job === 'build' && !existsSync(TSC))
    return { name: part.name, not_run: 'this program folder has no compiler: its updates compile nothing here' };
  const calls = part.calls ?? 0;
  await unlessHalted(upTo(Math.max(part.installs ?? 1, Math.ceil(calls / CALLS_PER_INSTALL))));
  say(`${part.name}: ${part.about}, ${opts.seconds} s …`);
  const seats = [];
  let job;
  try {
    for (let i = 0; i < (part.meetings ?? 0); i++) seats.push(await unlessHalted(openMeeting(chrome)));
    for (let i = 0; i < calls; i++) {
      const account = installs[i % installs.length].account;
      await unlessHalted(world.ask({ do: 'call', key: `${part.name}-${i}`, id: account }));
    }
    if (part.job) job = startJob(part.job);
    // The greeting and the first answer are over before the window starts, or have been waited for long enough.
    const until = Date.now() + 30_000;
    await unlessHalted(wait(4000));
    while (!(await unlessHalted(world.ask({ do: 'settled' }))) && Date.now() < until) await unlessHalted(wait(200));
    await unlessHalted(world.ask({ do: 'mark' }));
    const measured = await unlessHalted(
      measure(opts.seconds, () => ({
        cardea: installs.map((one) => one.pid),
        ...(seats.length > 0 ? { meetings: seats.map((one) => one.pid) } : {}),
        ...(job ? { [part.job]: job.pids } : {}),
        test: [world.pid],
      })),
    );
    const { calls: heard, streams, unknown } = await unlessHalted(world.ask({ do: 'read' }));
    for (const one of installs)
      if (one.service.over()) throw new Error(`install ${one.index + 1} ended by itself:\n${tail(one.service.log)}`);
    if (job?.failed) throw new Error(job.failed);
    const sound = soundOf(heard, streams);
    return {
      name: part.name,
      about: part.about,
      installs: installs.length,
      ...(seats.length > 0 ? { meetings: seats.length } : {}),
      ...(sound ? { sound } : {}),
      machine: measured,
      ...(job ? { [`${part.job}s_finished`]: job.rounds } : {}),
      ...(unknown.length > 0 ? { unknown_requests: unknown } : {}),
    };
  } finally {
    job?.stop();
    if (!stopping) {
      if (job) await end(job.pids.map((pid) => ({ pid, exited: job.done })));
      await world.ask({ do: 'hangup' }).catch(() => {});
      await end(seats);
      for (const seat of seats) rmSync(seat.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      // Summaries and memory cards are written after a call; the next part starts from quiet.
      if (calls > 0) await unlessHalted(wait(3000));
    }
  }
}

// ---- The result -------------------------------------------------------------------------------------

function report(result) {
  const cell = (value, unit = '') => (value === undefined ? '-' : `${value}${unit}`);
  const rows = [
    [
      'part',
      'calls',
      'reply',
      '95%',
      'worst',
      'late',
      'silent',
      'busy',
      'Cardea',
      'free',
      'heat',
      'written',
      'verdict',
    ],
  ];
  for (const part of result.parts) {
    if (part.not_run) {
      rows.push([part.name, ...Array(11).fill('-'), part.failed ? 'went wrong' : 'not run']);
      continue;
    }
    const { sound, machine: m } = part;
    rows.push([
      part.name,
      cell(sound?.calls),
      cell(sound?.first_reply_ms.median, ' ms'),
      cell(sound?.first_reply_ms.p95, ' ms'),
      cell(sound?.first_reply_ms.worst, ' ms'),
      cell(sound?.late_frames),
      cell(sound?.heard_silences),
      `${m.processor_percent}%`,
      cell(m.memory_mb_by_group.cardea, ' MB'),
      `${m.least_available_mb} MB`,
      cell(m.hottest_c, ' °C'),
      cell(m.disk_written_mb, ' MB'),
      part.verdict,
    ]);
  }
  say(`\n${table(rows)}\n`);
  for (const part of result.parts) {
    if (part.not_run) say(`${part.name}: ${part.failed ? 'went wrong' : 'not run'}. ${part.not_run}`);
    else
      say(
        `${part.name}: ${part.verdict}${part.reasons.length > 0 ? `. ${part.reasons.map((one) => one.text).join('; ')}` : ''}.`,
      );
  }
  if (result.idle_installs)
    say(
      `\nIdle installs: ${result.idle_installs.mb_each} MB each; about ${result.idle_installs.more_that_fit} fit beside what ran before the test, leaving ${JUDGE.availableMb[0]} MB free.`,
    );
  for (const { name, meetings, machine: m } of result.parts.filter((part) => part.meetings))
    say(
      `One meeting seat, in ${name}: ${round(m.memory_mb_by_group.meetings / meetings)} MB and ${round(m.processor_by_group.meetings / meetings)}% of one core.`,
    );
  if (result.first_to_break) say(result.first_to_break);
  if (result.processor_percent_before > JUDGE.busyBeforePercent) say(busyBefore(result.processor_percent_before));
  if (result.stopped) say(`\nStopped early: ${result.stopped}. The parts after that did not run.`);
  say(`The figures are in ${resultFile}`);
}

const result = {
  v: 1,
  started_at: new Date().toISOString(),
  machine: {
    arch: process.arch,
    cores: (await import('node:os')).cpus().length,
    memory_mb: round(machine.memory().totalMb),
    node: process.version,
  },
  live_install_watched: opts.liveHome !== undefined,
  seconds_per_part: opts.seconds,
  stand_ins_ms: STAND_IN_MS,
  limits: { stop: STOP, judge: JUDGE },
  parts: [],
};
const save = () => writeFileSync(resultFile, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });

let code = 0;
const unwatch = watch();
try {
  const availableAtStart = machine.memory().availableMb;
  const problem = (await askedLive()) ?? stopFor(looks());
  if (problem) halt(problem, 3);
  await unlessHalted(Promise.resolve());
  if (opts.noLive) say('No live install is watched.');
  const before = machine.processor();
  await unlessHalted(wait(3000));
  const now = machine.processor();
  const busy = round((100 * (now.busy - before.busy)) / Math.max(1, now.total - before.total));
  result.processor_percent_before = busy;
  if (busy > JUDGE.busyBeforePercent) say(busyBefore(busy));
  world = await unlessHalted(startWorld());
  for (const part of opts.parts) {
    const measured = await runPart(part);
    if (measured.machine)
      Object.assign(
        measured,
        judge(
          measured,
          result.parts.find((one) => one.name === 'calls-1'),
        ),
      );
    result.parts.push(measured);
    if (measured.failed) code = 1;
    if (part.name === 'idle' && measured.machine) {
      const each = Math.max(1, round(measured.machine.memory_mb_by_group.cardea / measured.installs));
      result.idle_installs = { mb_each: each, more_that_fit: idleThatFit(availableAtStart, each) };
    }
    save();
  }
} catch (error) {
  if (stopping) {
    result.stopped = stopping.reason;
    code = stopping.code;
  } else {
    console.error(`The load test failed: ${error.message}`);
    result.failed = error.message;
    code = 1;
  }
} finally {
  unwatch();
}
// A second Ctrl-C must not cut the clearing short, so the handlers stay.
try {
  await run.release();
} catch (error) {
  console.error(`Not everything was cleared: ${error.message}. The next start tries again.`);
  code ||= 1;
}
if (result.parts.some((part) => part.machine)) result.first_to_break = firstToBreak(result.parts);
save();
report(result);
process.exit(code);
