import { describe, expect, it } from 'vitest';
import { backoffDelay, type CloudflaredEvent } from '../../src/tunnel/cloudflared.js';
import { fakeCloudflared, LOCAL } from '../support/fake-tunnel.js';

const FIRST = 'https://first-sample-tunnel-words.trycloudflare.com';
const SECOND = 'https://second-sample-tunnel-words.trycloudflare.com';
const BACKOFF = { initialMs: 10, maxMs: 40 };

describe('S1.86 cloudflared restart', () => {
  it('crash restarts and reports the new address', async () => {
    const events: CloudflaredEvent[] = [];
    // The timing comes from the backoff alone. On a loaded host each fake start (a node process) can take
    // seconds, so the test waits for the address change itself, bounded only by the test timeout, and
    // the ready timeout stays far above any start: one start passing it would add a restart and a start.
    // Up with FIRST, then a crash, four starts that die before an address, and up again with SECOND.
    const fake = fakeCloudflared(
      [
        { url: FIRST, exitAfterMs: 150 },
        { exitAfterMs: 0 },
        { exitAfterMs: 0 },
        { exitAfterMs: 0 },
        { exitAfterMs: 0 },
        { url: SECOND },
      ],
      { backoff: BACKOFF, readyTimeoutMs: 60_000, onEvent: (event) => events.push(event) },
    );
    const handle = await fake.provider.start(LOCAL);
    expect(handle.publicUrl).toBe(FIRST);
    const changes: string[] = [];
    handle.onUrlChange((url) => changes.push(url));
    const changed = new Promise<void>((resolve) => handle.onUrlChange(() => resolve()));

    await changed;
    // Nothing more arrives while the new process stays up.
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(changes).toEqual([SECOND]);
    expect(handle.publicUrl).toBe(SECOND);
    const delays = events.flatMap((event) => (event.type === 'restart_scheduled' ? [event.delayMs] : []));
    expect(delays).toEqual([10, 20, 40, 40, 40]);
    expect(Math.max(...delays)).toBeLessThanOrEqual(BACKOFF.maxMs);
    expect(fake.starts()).toHaveLength(6);
    await handle.stop();
  });

  it('the backoff doubles up to its cap', () => {
    expect([0, 1, 2, 3, 10, 100].map((n) => backoffDelay(n, { initialMs: 1_000, maxMs: 30_000 }))).toEqual([
      1_000, 2_000, 4_000, 8_000, 30_000, 30_000,
    ]);
  });
});
