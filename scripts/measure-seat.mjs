#!/usr/bin/env node
// Measures what one seat costs on this machine (PANT-2888): the memory and CPU of a process and all
// of its children, sampled over a window. Run it from the checkout after `npm run build`.
//
//   node scripts/measure-seat.mjs pid <pid> [--seconds 60]
//       Samples a running process tree: `cardea start` while idle, or while a phone call is up.
//   node scripts/measure-seat.mjs meet [--seconds 60] [--chrome <path>] [--headless]
//       Starts a headful Chrome with the Meet camera code of this build (the character drawn on a
//       1280x720 canvas at 15 frames a second), sends that camera and the voice over a WebRTC
//       loopback so the stream is encoded and decoded once, and samples Chrome's process tree.
//       It reaches no network: the Meet address is answered by a local stand-in page.
//       --headless is a proxy for a machine with no display; a real seat is headful (under Xvfb on a server).
//
// Memory is the sum over the tree: PSS on Linux (shared pages counted once), RSS elsewhere (shared
// pages counted in every process, so it reads high). CPU is the CPU time used in the window over
// its length, in percent of one core. Prints one JSON line.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { cpus, platform, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { openSeat } from './load/seat.mjs';

const MB = 1024 * 1024;

function usage(message) {
  if (message) console.error(message);
  console.error(
    'Usage: node scripts/measure-seat.mjs pid <pid> [--seconds N] | meet [--seconds N] [--chrome <path>] [--headless]',
  );
  process.exit(2);
}

function option(args, name, fallback) {
  const at = args.indexOf(name);
  if (at === -1) return fallback;
  const value = args[at + 1];
  if (value === undefined) usage(`${name} needs a value`);
  return value;
}

/** `[dd-]hh:mm:ss[.cc]` or `mm:ss.cc` as seconds. */
function cpuSeconds(text) {
  const [days, rest] = text.includes('-') ? text.split('-') : ['0', text];
  return rest.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) + Number(days) * 86400;
}

function processTable() {
  const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=,time='], { encoding: 'utf8' });
  return out
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .map(([pid, ppid, rss, time]) => ({
      pid: Number(pid),
      ppid: Number(ppid),
      rssKb: Number(rss),
      cpu: cpuSeconds(time),
    }));
}

function pssKb(pid) {
  if (platform() !== 'linux') return undefined;
  try {
    const match = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8').match(/^Pss:\s+(\d+) kB/m);
    return match ? Number(match[1]) : undefined;
  } catch {
    return undefined;
  }
}

/** The process and every descendant, with memory in bytes and CPU seconds so far. */
function tree(root) {
  const table = processTable();
  const children = new Map();
  for (const row of table) children.set(row.ppid, [...(children.get(row.ppid) ?? []), row]);
  const rows = [];
  const walk = (row) => {
    rows.push(row);
    for (const child of children.get(row.pid) ?? []) walk(child);
  };
  const top = table.find((row) => row.pid === root);
  if (top) walk(top);
  let memory = 0;
  let pss = true;
  for (const row of rows) {
    const kb = pssKb(row.pid);
    if (kb === undefined) pss = false;
    memory += (kb ?? row.rssKb) * 1024;
  }
  return { processes: rows.length, memory, cpu: rows.reduce((sum, row) => sum + row.cpu, 0), pss };
}

async function sample(root, seconds) {
  const first = tree(root);
  if (first.processes === 0) throw new Error(`No process ${root}.`);
  const started = Date.now();
  const memory = [];
  let last = first;
  while (Date.now() - started < seconds * 1000) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    last = tree(root);
    if (last.processes === 0) break;
    memory.push(last.memory);
  }
  const wall = (Date.now() - started) / 1000;
  memory.sort((a, b) => a - b);
  return {
    seconds: Math.round(wall),
    processes: last.processes,
    memory: last.pss ? 'pss' : 'rss',
    memory_mb_median: Math.round(memory[Math.floor(memory.length / 2)] / MB),
    memory_mb_peak: Math.round(memory.at(-1) / MB),
    cpu_percent_of_one_core: Math.round(((last.cpu - first.cpu) / wall) * 100),
  };
}

function defaultChrome() {
  for (const dir of (process.env.PATH ?? '').split(':')) {
    try {
      execFileSync('test', ['-x', join(dir, 'google-chrome-stable')]);
      return join(dir, 'google-chrome-stable');
    } catch {
      // Next.
    }
  }
  if (platform() === 'darwin') return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  usage('No google-chrome-stable on PATH; pass --chrome <path>.');
}

async function meet(seconds, chrome, headless) {
  const dir = await mkdtemp(join(tmpdir(), 'cardea-seat-'));
  let seat;
  try {
    seat = await openSeat({ dir, chrome, headless });
    // Playwright starts Chrome as this process's only child.
    const browser = processTable().find((row) => row.ppid === process.pid && row.pid !== process.pid);
    if (browser === undefined) throw new Error('Chrome was started, but its process was not found.');
    return await sample(browser.pid, seconds);
  } finally {
    await seat?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

const [mode, ...args] = process.argv.slice(2);
const seconds = Number(option(args, '--seconds', '60'));
if (!Number.isFinite(seconds) || seconds < 5) usage('--seconds must be 5 or more');
const machine = { platform: platform(), cores: cpus().length, total_mb: Math.round(totalmem() / MB) };
if (mode === 'pid') {
  const pid = Number(args[0]);
  if (!Number.isInteger(pid) || pid < 1) usage('pid needs a process id');
  console.log(JSON.stringify({ mode, machine, ...(await sample(pid, seconds)) }));
} else if (mode === 'meet') {
  const headless = args.includes('--headless');
  const measured = await meet(seconds, option(args, '--chrome', undefined) ?? defaultChrome(), headless);
  console.log(JSON.stringify({ mode, headless, machine, ...measured }));
} else {
  usage();
}
