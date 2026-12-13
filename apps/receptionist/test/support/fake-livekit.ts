// Helpers for tests that run the local voice glue against the fake server and worker in
// fake-livekit-pair.mjs.
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FAKE = fileURLToPath(new URL('./fake-livekit-pair.mjs', import.meta.url));

async function isFree(port: number): Promise<boolean> {
  const server = createServer();
  return new Promise((resolve) => {
    server.once('error', () => resolve(false));
    server.listen({ host: '127.0.0.1', port }, () => server.close(() => resolve(true)));
  });
}

/** Three free ports in a row, below the ephemeral range so the link server's port 0 cannot take one. */
export async function freePorts(): Promise<number> {
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 10_000);
    if ((await isFree(port)) && (await isFree(port + 1)) && (await isFree(port + 2))) return port;
  }
}

export interface Event {
  role: 'server' | 'worker';
  start?: boolean;
  term?: boolean;
  args?: string[];
  env?: string[];
  got?: { t: string; text?: string; id?: number };
}

export function events(file: string): Event[] {
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Event);
  } catch {
    return [];
  }
}

export async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A wrapper the glue runs as the server binary or the node binary: it hands node the fake, the role and the room. */
export function wrapper(dir: string, role: 'server' | 'worker', file: string, room: string): string {
  const path = join(dir, `${role}.sh`);
  writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" ${role} "${file}" "${room}" "$@"\n`);
  chmodSync(path, 0o755);
  return path;
}
