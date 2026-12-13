// S1.106: the supervisor waits for the dev server's readiness before it
// starts the worker, stops them in reverse order, names a busy port, and
// reports a crashed child (stopping the other) instead of restarting it.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type ChildSpec,
  type PairHandle,
  SupervisorError,
  startVoicePair,
} from '../../../src/adapters/voice-runtime/livekit/supervisor.js';

const FAKE = fileURLToPath(new URL('../../support/fake-livekit-child.mjs', import.meta.url));

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-livekit-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function listenOn(port: number): Promise<Server> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen({ host: '127.0.0.1', port }, () => resolve(server));
  });
}

async function freePort(): Promise<number> {
  const server = await listenOn(0);
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function child(
  role: 'server' | 'worker',
  events: string,
  port: number | '-',
  readyAfterMs = 0,
  exit?: [number, number],
) {
  const spec: ChildSpec = {
    command: process.execPath,
    args: [
      FAKE,
      role,
      events,
      String(port),
      String(readyAfterMs),
      exit ? String(exit[0]) : '-',
      String(exit?.[1] ?? 0),
    ],
    env: { PATH: '/usr/bin:/bin' },
  };
  return spec;
}

const read = (events: string) => (existsSync(events) ? readFileSync(events, 'utf8').trim().split('\n') : []);

async function started(handle: Promise<PairHandle>): Promise<PairHandle> {
  const pair = await handle;
  cleanup.push(() => pair.stop());
  return pair;
}

describe('livekit supervisor', () => {
  it('order, readiness, busy port, crash reporting', async () => {
    // Order and readiness: the worker starts only after the server answers 200; stop is reverse order.
    {
      const events = join(scratch(), 'events');
      const port = await freePort();
      const pair = await started(
        startVoicePair({
          server: child('server', events, port, 400),
          worker: child('worker', events, '-'),
          serverPort: port,
          ports: [port],
        }),
      );
      // Spawning a Node child is slow on a loaded host; the default 1 s poll is too tight.
      await expect
        .poll(() => read(events), { timeout: 5000 })
        .toEqual(['server-start', 'server-ready', 'worker-start']);
      await pair.stop();
      expect(read(events)).toEqual(['server-start', 'server-ready', 'worker-start', 'worker-term', 'server-term']);
      expect(await pair.ended).toEqual({ reason: 'stopped' });
    }

    // A busy port is named and nothing is spawned.
    {
      const events = join(scratch(), 'events');
      const port = await freePort();
      const busy = await freePort();
      const holder = await listenOn(busy);
      cleanup.push(() => new Promise<void>((resolve) => holder.close(() => resolve())));
      const attempt = startVoicePair({
        server: child('server', events, port),
        worker: child('worker', events, '-'),
        serverPort: port,
        ports: [port, busy],
      });
      await expect(attempt).rejects.toBeInstanceOf(SupervisorError);
      await expect(attempt).rejects.toMatchObject({
        code: 'port_busy',
        message: expect.stringContaining(`Port ${busy}`),
      });
      expect(read(events)).toEqual([]);
    }

    // A worker that crashes stops the server and is reported, not restarted.
    {
      const events = join(scratch(), 'events');
      const port = await freePort();
      const pair = await started(
        startVoicePair({
          server: child('server', events, port),
          worker: child('worker', events, '-', 0, [200, 3]),
          serverPort: port,
          ports: [port],
        }),
      );
      const end = await pair.ended;
      expect(end).toMatchObject({ reason: 'crashed', child: 'worker', code: 3 });
      expect(end.reason === 'crashed' && end.message).toContain('not restarted');
      expect(read(events)).toEqual(['server-start', 'server-ready', 'worker-start', 'server-term']);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(read(events).filter((e) => e === 'worker-start')).toHaveLength(1);
    }

    // A server that dies before it is ready fails the start; the worker never runs.
    {
      const events = join(scratch(), 'events');
      const port = await freePort();
      const attempt = startVoicePair({
        server: child('server', events, port, 10_000, [100, 1]),
        worker: child('worker', events, '-'),
        serverPort: port,
        ports: [port],
      });
      await expect(attempt).rejects.toMatchObject({ code: 'server_not_ready' });
      expect(read(events)).toEqual(['server-start']);
    }
  }, 20_000);
});
