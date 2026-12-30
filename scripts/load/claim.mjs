// What a load test run owns (PANT-4297), and how the next one finds it after a crash or a kill -9.
//
//   <work>/cardea-load-test.txt   says the folder is the load test's; a folder that is not empty and lacks it is refused
//   <work>/run.json               the run going on: its folder, a random mark, the start of the machine
//   <work>/pids                   one line of /proc/<pid>/stat for every process it started, written by that process
//                                 itself before it becomes the program, so none is ever missing
//   <work>/run-<id>/              homes and everything else it made, with the mark in .cardea-load-test
//   <work>/results/               the results; kept
//
// A leftover process is ended only when its pid still has the start time that was written down. A leftover folder is
// deleted only when it holds the mark. Nothing is looked for by name.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve, sep } from 'node:path';
import { bootId, parseStat, processes, processOf, treeOf } from './machine.mjs';

const OURS = 'cardea-load-test.txt';
const MARK = '.cardea-load-test';

export class Refused extends Error {}

const inside = (child, parent) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/**
 * One run on the machine at a time: a socket with a name and no file, which the system takes back however the holder
 * ends. Resolves to undefined when another run holds it.
 */
export function onlyOne(name = 'cardea-load-test') {
  return new Promise((done, failed) => {
    const lock = createServer((socket) => socket.destroy());
    lock.once('error', (error) => (error.code === 'EADDRINUSE' ? done(undefined) : failed(error)));
    lock.listen({ path: `\0${name}` }, () => {
      lock.unref();
      done(lock);
    });
  });
}

function linesOf(file) {
  try {
    return readFileSync(file, 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

// The child writes its own line before it becomes the program, so a kill -9 of the load test cannot leave one that
// nobody knows of; and it asks to be the first to go when the machine runs out of memory.
const WRAP =
  'read -r line < "/proc/$$/stat"; printf "%s\\n" "$line" >> "$0"; echo 1000 > "/proc/$$/oom_score_adj"; exec "$@"';

/** Starts a process `run` (from `claim`) answers for, in a session of its own. With `talk`, messages go both ways. */
export function startOwn(run, command, args, { env, log, talk = false, cwd = run.folder }) {
  const file = openSync(log, 'a', 0o600);
  const child = spawn('/bin/sh', ['-c', WRAP, run.pidsFile, command, ...args], {
    cwd,
    env,
    detached: true,
    stdio: ['ignore', file, file, ...(talk ? ['ipc'] : [])],
  });
  closeSync(file);
  run.children?.add(child);
  let over = false;
  const exited = new Promise((resolve) => {
    child.once('error', () => resolve(-1));
    child.once('exit', (code) => resolve(code ?? -1));
  }).then((code) => {
    over = true;
    run.children?.delete(child);
    return code;
  });
  return { child, pid: child.pid, exited, over: () => over, log };
}

/** The processes written down that still run, with everything they started. */
export function stillRunning(pidsFile) {
  const table = processes();
  const roots = linesOf(pidsFile)
    .map(parseStat)
    .filter((was) => was !== undefined && table.get(was.pid)?.start === was.start)
    .map((was) => was.pid);
  return treeOf(table, roots).filter((row) => row.pid !== process.pid);
}

/** Ends every process written down, at once, and waits until they are gone. Returns how many there were. */
export async function endAll(pidsFile, waitMs = 10_000) {
  const until = Date.now() + waitMs;
  let ended = 0;
  for (;;) {
    const rows = stillRunning(pidsFile);
    if (rows.length === 0) return ended;
    ended = Math.max(ended, rows.length);
    for (const row of rows) {
      if (processOf(row.pid)?.start !== row.start) continue;
      try {
        process.kill(row.pid, 'SIGKILL');
      } catch {
        // Gone meanwhile.
      }
    }
    if (Date.now() > until) throw new Error(`${rows.length} processes of the load test could not be ended`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

/** Deletes a run folder of ours; one without our mark is left alone and named. */
function removeRunFolder(work, { folder, mark }) {
  if (typeof folder !== 'string' || !/^run-[0-9a-f]+$/.test(folder)) return undefined;
  const path = join(work, folder);
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (found === undefined) return undefined;
  const own = found.isDirectory() && linesOf(join(path, MARK))[0] === mark;
  // A run that died between making the folder and marking it leaves an empty one.
  const empty = found.isDirectory() && readdirSync(path).length === 0;
  if (!own && !empty) return path;
  rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  return undefined;
}

/** The folder of the load test, made or recognised; never one of somebody else and never inside the live home. */
export function workFolder(wanted, liveHome) {
  const path = resolve(wanted);
  if (liveHome !== undefined) {
    const live = realpathSync(liveHome);
    // The folder itself may not exist yet: its nearest parent that does decides where it really is.
    let real = path;
    let rest = '';
    while (!existsSync(real)) {
      rest = join(real.slice(real.lastIndexOf(sep) + 1), rest);
      real = resolve(real, '..');
    }
    const at = join(realpathSync(real), rest);
    if (inside(at, live) || inside(live, at))
      throw new Refused(`${path} and the live home ${live} overlap; name another --work.`);
  }
  if (existsSync(path)) {
    if (!lstatSync(path).isDirectory()) throw new Refused(`${path} is not a folder.`);
    if (readdirSync(path).length > 0 && !existsSync(join(path, OURS)))
      throw new Refused(`${path} holds other things and is not a folder of the load test; name another --work.`);
  } else mkdirSync(path, { recursive: true, mode: 0o700 });
  writeFileSync(join(path, OURS), 'The Cardea load test keeps its throwaway installs and its results here.\n');
  return path;
}

/** Takes the folder for this run, after clearing what a run that died left behind. The caller holds `onlyOne`. */
export async function claim(work, log = () => {}) {
  const runFile = join(work, 'run.json');
  const pidsFile = join(work, 'pids');
  if (existsSync(runFile)) {
    let old = {};
    try {
      old = JSON.parse(readFileSync(runFile, 'utf8'));
    } catch {
      throw new Refused(`${runFile} cannot be read; look at ${work} by hand.`);
    }
    // After a restart of the machine the numbers belong to other processes.
    const sameStart = old.boot === bootId();
    if (sameStart && old.pid !== process.pid && processOf(old.pid)?.start === old.start)
      throw new Refused('Another load test is running; wait for it or stop it first.');
    const ended = sameStart ? await endAll(pidsFile) : 0;
    const left = removeRunFolder(work, old);
    if (left) throw new Refused(`${left} does not carry the mark of the run that made it; look at it by hand.`);
    log(`Cleared what an earlier run left behind (${ended} processes).`);
  }
  rmSync(pidsFile, { force: true });
  // Short: Chrome puts a socket in a folder below it, and the path of a socket holds 107 characters.
  const id = randomBytes(3).toString('hex');
  const run = {
    v: 1,
    pid: process.pid,
    start: processOf(process.pid).start,
    boot: bootId(),
    folder: `run-${id}`,
    mark: randomBytes(16).toString('hex'),
  };
  writeFileSync(`${runFile}.new`, `${JSON.stringify(run)}\n`, { mode: 0o600 });
  renameSync(`${runFile}.new`, runFile);
  const folder = join(work, run.folder);
  mkdirSync(folder, { mode: 0o700 });
  writeFileSync(join(folder, MARK), `${run.mark}\n`);
  const known = new Set();
  /** Those started a moment ago may not have written themselves down yet; this process still holds them. */
  const children = new Set();
  return {
    folder,
    pidsFile,
    children,
    /** Writes down processes a child of ours started (a browser's), in case that child goes first. */
    note(rows) {
      for (const { pid, start } of rows) {
        const key = `${pid}:${start}`;
        if (known.has(key)) continue;
        known.add(key);
        appendFileSync(pidsFile, `${pid} (noted) S 0${' 0'.repeat(17)} ${start}\n`);
      }
    },
    /** Ends everything this run started and deletes everything it made, except the results. */
    async release() {
      await endAll(pidsFile);
      for (const child of children) child.kill('SIGKILL');
      const left = removeRunFolder(work, run);
      if (left) throw new Error(`${left} was not deleted: its mark is gone`);
      rmSync(pidsFile, { force: true });
      rmSync(runFile, { force: true });
    },
  };
}
