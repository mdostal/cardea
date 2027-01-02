// How a mailbox search shares one account's allowance with the live channel (PANT-5010). Gmail refused a burst of about
// eight requests at a time, and the live channel reads and drafts on the same allowance. So a search asks one or two
// things at a time with a short gap, and only while no live request is out: the live channel never waits behind it.
// When the server says "slow down", the search backs off and tries the same request again a few times.

/** Whether a failed request says "not now, too many". */
export type TooMany = (error: unknown) => boolean;

export interface PaceOptions {
  /** How many search requests may be out at once. */
  readonly slowAtOnce?: number;
  /** The least time between two search requests, in milliseconds. */
  readonly gapMs?: number;
  /** The first wait after "too many", doubled on each one after, up to `backoffMaxMs`. */
  readonly backoffMs?: number;
  readonly backoffMaxMs?: number;
  /** How often one search request is tried again after "too many". */
  readonly retries?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface MailPace {
  /** A request of the live channel: it goes at once, and searches hold back while it is out. */
  live<T>(work: () => Promise<T>): Promise<T>;
  /** A request of a search: it waits for its turn, and is tried again after "too many". */
  slow<T>(work: () => Promise<T>, signal: AbortSignal, tooMany: TooMany): Promise<T>;
  /** How many live requests are out, for tests. */
  readonly busy: () => number;
}

const SLOW_AT_ONCE = 2;
const GAP_MS = 100;
const BACKOFF_MS = 2_000;
const BACKOFF_MAX_MS = 30_000;
const RETRIES = 3;
/** How often a waiting search looks again whether the live channel is done. */
const LOOK_MS = 50;

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', stop, { once: true });
  });
}

export function mailPace(options: PaceOptions = {}): MailPace {
  const atOnce = options.slowAtOnce ?? SLOW_AT_ONCE;
  const gap = options.gapMs ?? GAP_MS;
  const backoff = options.backoffMs ?? BACKOFF_MS;
  const backoffMax = options.backoffMaxMs ?? BACKOFF_MAX_MS;
  const retries = options.retries ?? RETRIES;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? wait;
  let live = 0;
  let slow = 0;
  let last = Number.NEGATIVE_INFINITY;
  /** No search request before this time: set by "too many", for every search on the account. */
  let calm = Number.NEGATIVE_INFINITY;

  /** Waits until a search request may go, then takes its place. Checked and taken in one step: no await between. */
  async function turn(signal: AbortSignal): Promise<void> {
    for (;;) {
      signal.throwIfAborted();
      const at = now();
      const until = Math.max(last + gap, calm);
      if (live === 0 && slow < atOnce && at >= until) {
        slow++;
        last = at;
        return;
      }
      await sleep(live > 0 || slow >= atOnce ? LOOK_MS : Math.max(1, until - at), signal);
    }
  }

  return {
    async live(work) {
      live++;
      try {
        return await work();
      } finally {
        live--;
      }
    },
    async slow(work, signal, tooMany) {
      let delay = backoff;
      for (let tried = 0; ; tried++) {
        await turn(signal);
        try {
          return await work();
        } catch (error) {
          if (tried >= retries || !tooMany(error)) throw error;
          calm = Math.max(calm, now() + delay);
          delay = Math.min(delay * 2, backoffMax);
        } finally {
          slow--;
        }
      }
    },
    busy: () => live,
  };
}
