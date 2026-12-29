// Loopback ports chosen by a test before the service that listens on them starts. A port the system
// hands out (port 0) is no use here: once let go, any outgoing connection or port-0 listener of the
// machine may take it before the service does, which failed whole runs with EADDRINUSE. So ports come
// from below the range the system hands out from, and each is claimed for this process with a file
// every test process of the machine sees, so two test files never get the same one (PANT-4061).
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Below 32768, where Linux starts handing ports out itself, and clear of Cardea's own defaults. */
const FIRST = 12_000;
const LAST = 31_999;

/** test/setup.ts gives each test file its own TMPDIR and keeps the shared one in CARDEA_TEST_SHARED_TMP. */
const claims = () => {
  const dir = join(process.env.CARDEA_TEST_SHARED_TMP ?? tmpdir(), 'cardea-test-ports');
  mkdirSync(dir, { recursive: true });
  return dir;
};

const held = new Set<string>();
process.once('exit', () => {
  for (const file of held) rmSync(file, { force: true });
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Takes the port for this process; false when a living test process has it. */
function claim(port: number): boolean {
  const file = join(claims(), String(port));
  try {
    const fd = openSync(file, 'wx');
    writeSync(fd, String(process.pid));
    closeSync(fd);
    held.add(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  // A killed process leaves its claims behind. They are cleared for a later pick and never taken over
  // here: two processes clearing the same claim at once would otherwise both have the port.
  try {
    const owner = Number(readFileSync(file, 'utf8'));
    if (owner > 0 && !alive(owner)) rmSync(file, { force: true });
  } catch {
    // Its owner let it go meanwhile.
  }
  return false;
}

function letGo(port: number): void {
  const file = join(claims(), String(port));
  if (held.delete(file)) rmSync(file, { force: true });
}

async function isFree(port: number): Promise<boolean> {
  const server = createServer();
  return new Promise((resolve) => {
    server.once('error', () => resolve(false));
    server.listen({ host: '127.0.0.1', port }, () => server.close(() => resolve(true)));
  });
}

/** The first of `count` loopback ports in a row that nothing listens on and no other test will pick. */
export async function freePorts(count = 1): Promise<number> {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const first = FIRST + Math.floor(Math.random() * (LAST - FIRST - count + 2));
    const taken: number[] = [];
    for (let port = first; port < first + count; port++) {
      if (!claim(port)) break;
      taken.push(port);
      if (!(await isFree(port))) break;
      if (taken.length === count) return first;
    }
    for (const port of taken) letGo(port);
  }
  throw new Error(`no ${count} free ports in a row between ${FIRST} and ${LAST}`);
}

/** A loopback port nothing listens on and no other test will pick. */
export async function freePort(): Promise<number> {
  return freePorts(1);
}
