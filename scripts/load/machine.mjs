// What the load test (PANT-4297) reads of the machine: Linux only, no root, nothing written. Every function takes
// the root folder so a test can give it files of its own.
import { execFile, execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statfsSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const MB = 1024 * 1024;

const read = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};

let ticks;
/** Clock ticks a second, the unit of CPU times in /proc. */
export function ticksPerSecond() {
  try {
    ticks ??= Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' })) || 100;
  } catch {
    ticks = 100;
  }
  return ticks;
}

export function memory(root = '/') {
  const text = read(join(root, 'proc/meminfo')) ?? '';
  const kb = (name) => Number(text.match(new RegExp(`^${name}:\\s+(\\d+)`, 'm'))?.[1] ?? Number.NaN);
  return {
    totalMb: kb('MemTotal') / 1024,
    availableMb: kb('MemAvailable') / 1024,
    swapUsedMb: (kb('SwapTotal') - kb('SwapFree')) / 1024,
  };
}

/** CPU time of the whole machine since the start, in ticks. Waiting for the disk is not busy. */
export function processor(root = '/') {
  const fields = (read(join(root, 'proc/stat')) ?? '').split('\n')[0].trim().split(/\s+/).slice(1, 9).map(Number);
  const total = fields.reduce((sum, value) => sum + value, 0);
  return { total, busy: total - fields[3] - fields[4] };
}

/** `pid (name) state ppid …` as the fields the test needs. The name may hold spaces and brackets. */
export function parseStat(text) {
  const close = text.lastIndexOf(')');
  const pid = Number(text.slice(0, text.indexOf(' ')));
  const rest = text.slice(close + 2).split(' ');
  if (close === -1 || !Number.isInteger(pid) || rest.length < 20) return undefined;
  return {
    pid,
    ppid: Number(rest[1]),
    start: Number(rest[19]),
    ticks: Number(rest[11]) + Number(rest[12]),
    state: rest[0],
  };
}

/** One process, or undefined when it is gone (a process that only waits to be collected counts as gone). */
export function processOf(pid, root = '/') {
  const text = read(join(root, 'proc', String(pid), 'stat'));
  const found = text === undefined ? undefined : parseStat(text);
  return found === undefined || found.state === 'Z' || found.state === 'X' ? undefined : found;
}

export function processes(root = '/') {
  const table = new Map();
  for (const name of readdirSync(join(root, 'proc'))) {
    if (!/^\d+$/.test(name)) continue;
    const found = processOf(name, root);
    if (found !== undefined) table.set(found.pid, found);
  }
  return table;
}

/** The processes of `roots` with everything they started. */
export function treeOf(table, roots) {
  const children = new Map();
  for (const row of table.values()) children.set(row.ppid, [...(children.get(row.ppid) ?? []), row]);
  const rows = new Map();
  const walk = (row) => {
    if (row === undefined || rows.has(row.pid)) return;
    rows.set(row.pid, row);
    for (const child of children.get(row.pid) ?? []) walk(child);
  };
  for (const pid of roots) walk(table.get(pid));
  return [...rows.values()];
}

/** Memory of one process with shared pages counted once over all, in MB. */
export function pssMb(pid, root = '/') {
  const kb = read(join(root, 'proc', String(pid), 'smaps_rollup'))?.match(/^Pss:\s+(\d+)/m)?.[1];
  return kb === undefined ? 0 : Number(kb) / 1024;
}

/** Bytes one process had written to a disk. */
export const writtenBy = (pid, root = '/') =>
  Number(read(join(root, 'proc', String(pid), 'io'))?.match(/^write_bytes: (\d+)/m)?.[1] ?? 0);

/** The temperature of the processor, or the hottest zone when none says it is the processor's. */
export function temperature(root = '/') {
  const base = join(root, 'sys/class/thermal');
  let zones = [];
  try {
    zones = readdirSync(base).filter((name) => name.startsWith('thermal_zone'));
  } catch {
    return undefined;
  }
  const found = zones.flatMap((zone) => {
    const value = Number(read(join(base, zone, 'temp')) ?? Number.NaN) / 1000;
    return value > 0 && value < 150 ? [{ type: (read(join(base, zone, 'type')) ?? '').trim(), value }] : [];
  });
  const own = found.filter(({ type }) => /cpu|soc|x86_pkg/i.test(type));
  const used = own.length > 0 ? own : found;
  return used.length === 0 ? undefined : Math.max(...used.map(({ value }) => value));
}

/** What a Raspberry Pi says about slowing itself down; undefined on any other machine. */
export function throttled() {
  return new Promise((resolve) => {
    execFile('vcgencmd', ['get_throttled'], { timeout: 3000 }, (error, out) => {
      const bits = Number(String(out).match(/throttled=(0x[0-9a-f]+)/i)?.[1] ?? Number.NaN);
      // Bits 0 to 3: too little power, slowed, throttled, warm limit, each now.
      resolve(error || Number.isNaN(bits) ? undefined : { raw: `0x${bits.toString(16)}`, now: (bits & 0xf) !== 0 });
    });
  });
}

/** The block device that holds `path`, by its name in /sys/class/block; undefined when it has none (a RAM disk). */
export function deviceOf(path, root = '/') {
  const dev = statSync(path).dev;
  const numbers = `${(dev >> 8) & 0xfff}:${(dev & 0xff) | ((dev >> 12) & 0xfff00)}`;
  const byNumber = blockDevices(root).find((one) => one.numbers === numbers);
  if (byNumber) return byNumber.name;
  // btrfs and overlays have a number of their own: the mount table names the device.
  const mounts = (read(join(root, 'proc/self/mountinfo')) ?? '').split('\n').flatMap((line) => {
    const [left, right] = line.split(' - ');
    const fields = left?.split(' ') ?? [];
    return right && fields[4] ? [{ at: fields[4], source: right.split(' ')[1] }] : [];
  });
  for (let at = path; ; at = dirname(at)) {
    const mount = mounts.findLast((one) => one.at === at);
    if (mount) return mount.source.startsWith('/dev/') ? basename(mount.source) : undefined;
    if (at === dirname(at)) return undefined;
  }
}

function blockDevices(root) {
  return (read(join(root, 'proc/diskstats')) ?? '').split('\n').flatMap((line) => {
    const f = line.trim().split(/\s+/);
    return f.length < 13
      ? []
      : [{ name: f[2], numbers: `${f[0]}:${f[1]}`, written: Number(f[9]) * 512, busyMs: Number(f[12]) }];
  });
}

/** Bytes written to a device since the start, by anybody, and how long it was busy. */
export const diskOf = (name, root = '/') => blockDevices(root).find((one) => one.name === name);

export const freeDiskGb = (path) => {
  const { bavail, bsize } = statfsSync(path);
  return (bavail * bsize) / 1024 / MB;
};

export const loadNow = (root = '/') => Number((read(join(root, 'proc/loadavg')) ?? '').split(' ')[0]);
export const bootId = (root = '/') => (read(join(root, 'proc/sys/kernel/random/boot_id')) ?? '').trim();

/**
 * Follows the counters of processes that come and go: `add` takes what a process shows now, `total` is what was used
 * since the first look. A process that ends keeps what it showed last.
 */
export function counter() {
  const seen = new Map();
  let first = true;
  return {
    add(rows) {
      for (const { key, value } of rows) {
        const known = seen.get(key);
        if (known) known.last = value;
        else seen.set(key, { from: first ? value : 0, last: value });
      }
      first = false;
    },
    total: () => [...seen.values()].reduce((sum, { from, last }) => sum + last - from, 0),
  };
}
