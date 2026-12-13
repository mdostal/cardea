// A fixed-window request counter for the public mount. Keys are made only from bound route ids, so
// a stranger sending unknown paths cannot grow the table.

export interface RateLimiter {
  /** Counts one request under `key`; false when the key is over its limit for the current window. */
  take(key: string): boolean;
}

export function createRateLimiter(opts: { limit: number; windowMs: number; now?: () => number }): RateLimiter {
  const now = opts.now ?? Date.now;
  const windows = new Map<string, { start: number; count: number }>();
  return {
    take(key) {
      const at = now();
      const current = windows.get(key);
      if (current === undefined || at - current.start >= opts.windowMs) {
        windows.set(key, { start: at, count: 1 });
        return opts.limit >= 1;
      }
      current.count += 1;
      return current.count <= opts.limit;
    },
  };
}
