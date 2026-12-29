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
  // The other process first sees one port claimed here and one held by a listener here, then others from the top
  // down, since anything on the machine may have a given one.
  const claimed = await freePorts(3);
  const server = createServer();
  await new Promise<void>((resolve) => server.listen({ host: '127.0.0.1', port: claimed + 1 }, resolve));
  const script = `
    const picks = [${claimed}, ${claimed + 1}];
    let next = 31999;
    // Half a port up, so that rounding cannot land on the port below.
    Math.random = () => ((picks.shift() ?? next--) - 12000 + 0.5) / 20000;
    const { freePort } = await import(${JSON.stringify(MODULE)});
    console.log(await freePort());`;
  try {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    expect(Number(run.stdout), run.stderr).toBeGreaterThan(31_000);
    expect([claimed, claimed + 1]).not.toContain(Number(run.stdout));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
