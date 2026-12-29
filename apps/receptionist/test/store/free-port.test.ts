// PANT-4061: ports a test picks before its service starts are its own, whatever else runs on the machine.

import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { freePort, freePorts } from '../support/free-port.js';

const MODULE = fileURLToPath(new URL('../support/free-port.ts', import.meta.url));

it('picks below the range the system hands out from, and never the same port twice', async () => {
  const ports = await Promise.all(Array.from({ length: 40 }, () => freePort()));
  expect(new Set(ports).size).toBe(ports.length);
  expect(Math.max(...ports)).toBeLessThan(32_768);
});

it('gives a row of ports that no later pick falls into', async () => {
  const first = await freePorts(6);
  const later = await Promise.all(Array.from({ length: 40 }, () => freePort()));
  expect(later.filter((port) => port >= first && port < first + 6)).toEqual([]);
});

it('passes over a port another process claimed, and one something listens on', async () => {
  // The other process sees only two candidates: one claimed here, one held by a listener here.
  const claimed = await freePorts(3);
  const server = createServer();
  await new Promise<void>((resolve) => server.listen({ host: '127.0.0.1', port: claimed + 1 }, resolve));
  const script = `
    const picks = [${claimed}, ${claimed + 1}, 31999];
    // Half a port up, so that rounding cannot land on the port below.
    Math.random = () => ((picks.shift() ?? 31999) - 12000 + 0.5) / 20000;
    const { freePort } = await import(${JSON.stringify(MODULE)});
    console.log(await freePort());`;
  try {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    expect(run.stdout.trim(), run.stderr).toBe('31999');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
