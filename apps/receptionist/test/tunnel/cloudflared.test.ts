import { describe, expect, it, vi } from 'vitest';
import { quickTunnelArgs } from '../../src/tunnel/cloudflared.js';
import { TunnelError } from '../../src/tunnel/port.js';
import { fakeCloudflared, isAlive, LOCAL } from '../support/fake-tunnel.js';

const ADDRESS = 'https://quiet-river-sample-words.trycloudflare.com';

describe('S1.85 cloudflared quick tunnel', () => {
  it('address parsed from output', async () => {
    const fake = fakeCloudflared([{ url: ADDRESS }]);

    const handle = await fake.provider.start(LOCAL);

    expect(handle.publicUrl).toBe(ADDRESS);
    const [start] = fake.starts();
    expect(start?.args).toEqual(['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:18080']);
    expect(isAlive(start?.pid as number)).toBe(true);
    await handle.stop();
    expect(isAlive(start?.pid as number)).toBe(false);
  });

  it('timeout is named', async () => {
    // Long enough for the fake process to start and record itself on a saturated host.
    const fake = fakeCloudflared([{}], { readyTimeoutMs: 2500 });

    const started = fake.provider.start(LOCAL);

    await expect(started).rejects.toThrow(TunnelError);
    await expect(started).rejects.toMatchObject({ code: 'timeout' });
    await expect(started).rejects.toThrow(/no https:\/\/<name>\.trycloudflare\.com address within 2500 ms/);
    await expect(started).rejects.toThrow(/own_url/);
    const [start] = fake.starts();
    expect(isAlive(start?.pid as number)).toBe(false);
  });

  it('a start that is called off ends its process and does not wait for the address', async () => {
    const fake = fakeCloudflared([{}], { readyTimeoutMs: 60_000 });
    const off = new AbortController();
    const started = fake.provider.start(LOCAL, off.signal);
    started.catch(() => undefined);
    await vi.waitFor(() => expect(fake.starts()).toHaveLength(1), 20_000);

    off.abort();

    await expect(started).rejects.toThrow(TunnelError);
    expect(isAlive(fake.starts()[0]?.pid as number)).toBe(false);
  });

  it('a process that keeps exiting before an address fails with its exit named', async () => {
    const fake = fakeCloudflared([{ exitAfterMs: 0, exitCode: 3 }], {
      // Long enough for at least one spawn and exit on a saturated host.
      readyTimeoutMs: 3000,
      backoff: { initialMs: 200, maxMs: 400 },
    });

    await expect(fake.provider.start(LOCAL)).rejects.toThrow(/exited with code 3/);
    expect(fake.starts().length).toBeGreaterThan(1);
  });

  it('an IPv6 listener is bracketed in the local URL', () => {
    expect(quickTunnelArgs({ host: '::1', port: 8080 })).toContain('http://[::1]:8080');
  });
});
