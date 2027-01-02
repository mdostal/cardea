import { describe, expect, it } from 'vitest';
import { mailPace } from '../../../src/adapters/channel/mail-pace.js';

/** A clock that moves only when something sleeps on it. */
function fakeClock() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number, signal: AbortSignal) => {
      signal.throwIfAborted();
      t += ms;
      await Promise.resolve();
    },
  };
}

const tooMany = (error: unknown) => error instanceof Error && error.message === 'status 429';

describe('mail pace (PANT-5010)', () => {
  it('lets at most two search requests out at once, with a gap between them', async () => {
    const pace = mailPace({ gapMs: 20 });
    let out = 0;
    let most = 0;
    const starts: number[] = [];
    const work = async () => {
      out++;
      most = Math.max(most, out);
      starts.push(performance.now());
      await new Promise((resolve) => setTimeout(resolve, 5));
      out--;
    };
    await Promise.all(Array.from({ length: 6 }, () => pace.slow(work, new AbortController().signal, tooMany)));
    expect(most).toBeLessThanOrEqual(2);
    // Timers may fire a millisecond early.
    for (let i = 1; i < starts.length; i++) expect((starts[i] ?? 0) - (starts[i - 1] ?? 0)).toBeGreaterThanOrEqual(18);
  });

  it('holds a search request back while a live request is out, and never holds a live one', async () => {
    const clock = fakeClock();
    const pace = mailPace({ ...clock, gapMs: 0 });
    const order: string[] = [];
    let finishLive: () => void = () => {};
    const live = pace.live(
      () =>
        new Promise<void>((resolve) => {
          order.push('live start');
          finishLive = () => {
            order.push('live end');
            resolve();
          };
        }),
    );
    const slow = pace.slow(
      async () => {
        order.push('search');
      },
      new AbortController().signal,
      tooMany,
    );
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(order).toEqual(['live start']);
    expect(pace.busy()).toBe(1);
    finishLive();
    await Promise.all([live, slow]);
    expect(order).toEqual(['live start', 'live end', 'search']);
  });

  it('backs off after "too many", doubling, and tries the same request again', async () => {
    const clock = fakeClock();
    const pace = mailPace({ ...clock, gapMs: 0, backoffMs: 2_000, retries: 3 });
    const tries: number[] = [];
    const result = await pace.slow(
      async () => {
        tries.push(clock.now());
        if (tries.length < 3) throw new Error('status 429');
        return 'found';
      },
      new AbortController().signal,
      tooMany,
    );
    expect(result).toBe('found');
    expect(tries).toHaveLength(3);
    expect((tries[1] ?? 0) - (tries[0] ?? 0)).toBeGreaterThanOrEqual(2_000);
    expect((tries[2] ?? 0) - (tries[1] ?? 0)).toBeGreaterThanOrEqual(4_000);
  });

  it('gives up after the retries, and passes any other failure on at once', async () => {
    const clock = fakeClock();
    const pace = mailPace({ ...clock, gapMs: 0, backoffMs: 1, retries: 2 });
    let tries = 0;
    await expect(
      pace.slow(
        async () => {
          tries++;
          throw new Error('status 429');
        },
        new AbortController().signal,
        tooMany,
      ),
    ).rejects.toThrow('status 429');
    expect(tries).toBe(3);
    tries = 0;
    await expect(
      pace.slow(
        async () => {
          tries++;
          throw new Error('status 400');
        },
        new AbortController().signal,
        tooMany,
      ),
    ).rejects.toThrow('status 400');
    expect(tries).toBe(1);
  });

  it('stops waiting when the search is cancelled', async () => {
    const clock = fakeClock();
    const pace = mailPace({ ...clock });
    const stop = new AbortController();
    let release: () => void = () => {};
    const live = pace.live(() => new Promise<void>((resolve) => (release = resolve)));
    const slow = pace.slow(async () => 'never', stop.signal, tooMany);
    stop.abort(new Error('cancelled'));
    await expect(slow).rejects.toThrow('cancelled');
    release();
    await live;
  });
});
