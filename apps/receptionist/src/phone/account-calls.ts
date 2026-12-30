// How many calls the phone account of an install holds at once, and whether a meeting may take one (PANT-4256).
//
// A phone company counts every leg of the whole account: a caller, the phone it rings, a meeting. Over the limit a
// new caller gets no ring at all and Cardea never hears of them, so no meeting is dialled when that would leave no
// call for a caller, unless the operator said so for that meeting. The limit is the operator's: no request reads it.

/** A call being placed is counted this long, until its own channel or the account counts it. */
const PLACING_MS = 10_000;

export interface AccountCalls {
  /** Adds one phone channel's own count; the answer takes it away again. */
  count(legs: () => number): () => void;
  /** The legs this install has up now, on every receptionist. */
  up(): number;
  /**
   * Whether one more call may be made. `lastCall`: also when it leaves none for a caller. `live` asks the account what
   * is up, other programs' calls included; where it does not answer, nobody knows that a caller would
   * have one left, so only `lastCall` goes ahead, on what is known here.
   */
  lineFree(lastCall: boolean, live?: () => Promise<number>): Promise<boolean>;
}

export function createAccountCalls(deps: { limit(): Promise<number>; now(): number }): AccountCalls {
  const sources = new Set<() => number>();
  const up = () => [...sources].reduce((sum, legs) => sum + legs(), 0);
  let placing: { until: number; up: number } | undefined;
  let turn: Promise<unknown> = Promise.resolve();
  const free = async (lastCall: boolean, live?: () => Promise<number>) => {
    const [limit, there] = await Promise.all([deps.limit(), live === undefined ? 0 : live().catch(() => undefined)]);
    if (there === undefined && !lastCall) return false;
    const now = deps.now();
    const busy = Math.max(up(), there ?? 0, placing !== undefined && placing.until > now ? placing.up : 0);
    if (busy + (lastCall ? 1 : 2) > limit) return false;
    placing = { until: now + PLACING_MS, up: busy + 1 };
    return true;
  };
  return {
    count(legs) {
      sources.add(legs);
      return () => {
        sources.delete(legs);
      };
    },
    up,
    lineFree(lastCall, live) {
      // One at a time: two meetings that start together do not both take the last call.
      const mine = turn.then(() => free(lastCall, live));
      turn = mine.catch(() => {});
      return mine;
    },
  };
}
