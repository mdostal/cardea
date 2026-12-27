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

/** `count` free ports in a row (three per pair), below the ephemeral range so a port-0 listener cannot take one. */
export async function freePorts(count = 3): Promise<number> {
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 10_000);
    let free = true;
    for (let i = 0; i < count && free; i++) free = await isFree(port + i);
    if (free) return port;
  }
}

export interface Event {
  role: 'server' | 'worker';
  room?: string;
  start?: boolean;
  /** A port the fake could not take. */
  busy?: number;
  code?: string;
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

/**
 * A wrapper the glue runs as the server binary or the node binary: it hands node the fake, the role and the
 * room (several, comma-separated). `joinDelayMs` holds the worker's jobs back, for a line that serves after
 * the pair is up; `hangUp` closes each job's link once its turn is answered.
 */
export function wrapper(
  dir: string,
  role: 'server' | 'worker',
  file: string,
  room: string,
  opts: { joinDelayMs?: number; hangUp?: boolean } = {},
): string {
  const path = join(dir, `${role}.sh`);
  const delay = opts.joinDelayMs === undefined ? '' : `CARDEA_FAKE_JOIN_DELAY_MS=${opts.joinDelayMs} `;
  const hangUp = opts.hangUp ? 'CARDEA_FAKE_HANG_UP=1 ' : '';
  writeFileSync(
    path,
    `#!/bin/sh\n${delay}${hangUp}exec "${process.execPath}" "${FAKE}" ${role} "${file}" "${room}" "$@"\n`,
  );
  chmodSync(path, 0o755);
  return path;
}
