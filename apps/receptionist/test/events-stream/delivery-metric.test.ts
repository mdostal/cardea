// events.stream_delivery_p95_ms: publish 200 events and time each from `publish` to its frame
// arriving at a client over a loopback socket. The bound is loose (a busy machine runs the suite);
// the measured value is printed for the PR.
import { request as httpRequest } from 'node:http';
import { describe, expect, it } from 'vitest';
import { bearer, FULL_TOKEN, fixture, heard, started, streamPath, streamServer } from './support.js';

const EVENTS = 200;

describe('event stream delivery', () => {
  it('events.stream_delivery_p95_ms over loopback', async () => {
    const f = fixture();
    const { port } = await streamServer(f);
    const sentAt = new Map<string, number>();
    const latencies: number[] = [];

    let resolveDone: () => void = () => {};
    const done = new Promise<void>((r) => {
      resolveDone = r;
    });
    const opened = new Promise<void>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, path: streamPath(), headers: bearer(FULL_TOKEN) }, (res) => {
        let buffer = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          const now = performance.now();
          buffer += chunk;
          let end = buffer.indexOf('\n\n');
          while (end !== -1) {
            const id = /^id: (\d+)$/m.exec(buffer.slice(0, end))?.[1];
            buffer = buffer.slice(end + 2);
            const t0 = id === undefined ? undefined : sentAt.get(id);
            if (t0 !== undefined) latencies.push(now - t0);
            if (latencies.length === EVENTS) {
              req.destroy();
              resolveDone();
            }
            end = buffer.indexOf('\n\n');
          }
        });
        resolve();
      });
      req.on('error', reject);
      req.end();
    });
    await opened;

    for (let i = 0; i < EVENTS; i++) {
      const t0 = performance.now();
      const event = f.bus.publish(i === 0 ? started() : heard(i, `fixture line ${i}`));
      sentAt.set(String(event.seq), t0);
      // One event per turn of the event loop, as a live call would publish them.
      await new Promise((r) => setImmediate(r));
    }
    await done;

    const sorted = [...latencies].sort((a, b) => a - b);
    const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1] ?? Number.NaN;
    console.log(
      `events.stream_delivery_p95_ms=${p95.toFixed(2)} (n=${sorted.length}, p50=${sorted[Math.floor(sorted.length / 2)]?.toFixed(2)}, max=${sorted.at(-1)?.toFixed(2)})`,
    );
    expect(sorted).toHaveLength(EVENTS);
    expect(p95).toBeLessThan(250);
  });
});
