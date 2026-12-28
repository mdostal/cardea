// Keeps the way in from the internet open and the numbers pointed at it for as long as the service runs
// (PANT-3652). A way in that did not open at the start, or that stopped answering, was only repaired by a restart,
// and nobody was told. Now, once a minute:
// - no way in yet: open one again, with growing pauses up to five minutes;
// - the public address does not answer Cardea's own ping three times running: say so on the numbers. Ten times: open
//   a new way in, at most once in ten minutes and never while a call is live;
// - an address that has not answered once since its way in opened is replaced after two misses (PANT-3755): a quick
//   tunnel's new address that never made it into DNS does not come back by waiting. After three such replacements in a
//   row the ten-minute pace applies again, so a machine that is offline does not open a way in every two minutes;
// - it answers again, or a number did not take its address: give the numbers their address again.
//
// One step runs at a time, so two repairs never cross. Nothing here logs an address or a number.
import type { TunnelHandle } from '../tunnel/port.js';

/** What the operator reads on a number while the way in does not open. */
export const NO_WAY_IN =
  'Cardea could not open its way in from the internet. It keeps trying by itself. Check that this computer is online.';
/** What the operator reads while the public address of a running install does not answer. */
export const WAY_IN_SILENT =
  'The address calls come in at does not answer. Cardea keeps checking and repairs it by itself. Check that this computer is online.';

export const CHECK_EVERY_MS = 60_000;
/** Missed pings before the operator is told. */
const TELL_AFTER = 3;
/** Missed pings before a new way in is opened: one that only lost the network comes back with the same address. */
const REPLACE_AFTER = 10;
const REPLACE_EVERY_MS = 10 * 60_000;
/** Missed pings before an address that never answered is replaced (PANT-3755). */
export const FRESH_REPLACE_AFTER = 2;
/** The least time a way in whose address never answered is kept: just under two checks. */
const FRESH_REPLACE_EVERY_MS = 90_000;
/** Replacements of never-answered addresses in a row before the ten-minute pace applies again. */
const FRESH_REPLACEMENTS = 3;
/** Pauses between tries, in checks: 1, 2, 4, then 5 minutes. */
const PAUSES = [1, 2, 4, 5] as const;

export interface LineKeeperDeps {
  /** Opens the way in; absent when the operator gave an address of their own. */
  open?(signal: AbortSignal): Promise<TunnelHandle>;
  /** Stores a new address of the way in. */
  store(address: string): Promise<void>;
  /** The address calls come in at now, or undefined when there is none. */
  address(): Promise<string | undefined>;
  /** False once the operator chose an address of their own while this run holds a way in open. */
  stillOurs(): Promise<boolean>;
  /** Gives every number the address; false when one did not take it. */
  bind(address: string): Promise<boolean>;
  /** Puts `problem` on every number. */
  tell(problem: string): Promise<void>;
  /** Whether the address answers with Cardea's own ping. */
  answers(address: string): Promise<boolean>;
  /** How many calls are live. */
  liveCalls(): Promise<number>;
  warn(error: unknown, message: string): void;
  now?(): number;
  /** Runs `step` after the pause and returns how to call it off; a test drives it by hand. */
  later?(step: () => void, ms: number): () => void;
}

export interface LineKeeper {
  /** The first try, then a check every minute. Never rejects. */
  start(): Promise<void>;
  /** One check; the timer calls it, and so does a test. */
  check(): Promise<void>;
  stop(): Promise<void>;
}

const laterByTimer = (step: () => void, ms: number): (() => void) => {
  const timer = setTimeout(step, ms);
  timer.unref();
  return () => clearTimeout(timer);
};

/** Counts checks until the next try. */
function pause() {
  let tries = 0;
  let left = 0;
  return {
    due: () => left <= 0,
    tick: () => {
      left -= 1;
    },
    failed: () => {
      left = PAUSES[Math.min(tries, PAUSES.length - 1)] ?? 5;
      tries += 1;
    },
    reset: () => {
      tries = 0;
      left = 0;
    },
    first: () => tries === 0,
  };
}

export function createLineKeeper(deps: LineKeeperDeps): LineKeeper {
  const now = deps.now ?? Date.now;
  const later = deps.later ?? laterByTimer;
  const opening = pause();
  const binding = pause();
  let handle: TunnelHandle | undefined;
  let openedAt = 0;
  let missed = 0;
  /** Misses since the address last answered, across replacements: what the operator is told by. */
  let silent = 0;
  /** Whether the address of the way in opened last has answered once. */
  let answered = false;
  /** Replacements in a row of addresses that never answered. */
  let freshReplaced = 0;
  let told = false;
  /** Whether every number has the address calls come in at now. */
  let bound = false;
  const stopping = new AbortController();
  let starting: Promise<TunnelHandle> | undefined;
  let callOff: (() => void) | undefined;
  let last: Promise<void> = Promise.resolve();

  /** One step after the other; a step that fails is reported and the next one still runs. */
  const inTurn = (step: () => Promise<void>): Promise<void> => {
    last = last.then(async () => {
      if (stopping.signal.aborted) return;
      try {
        await step();
      } catch (error) {
        deps.warn(error, 'the check of the phone line failed; it is tried again in a minute');
      }
    });
    return last;
  };

  const tell = async (problem: string): Promise<void> => {
    told = true;
    bound = false;
    await deps.tell(problem);
  };

  const bind = async (address: string): Promise<void> => {
    bound = await deps.bind(address);
    told = false;
    if (bound) binding.reset();
    else binding.failed();
  };

  const adopt = async (address: string): Promise<void> => {
    if (!(await deps.stillOurs())) return;
    missed = 0;
    await deps.store(address);
    await bind(address);
  };

  const open = async (): Promise<void> => {
    if (deps.open === undefined) return;
    let opened: TunnelHandle;
    try {
      starting = deps.open(stopping.signal);
      opened = await starting;
    } catch (error) {
      if (stopping.signal.aborted) return;
      if (opening.first()) deps.warn(error, 'the way in from the internet did not open, so no call can arrive yet');
      opening.failed();
      await tell(NO_WAY_IN);
      return;
    } finally {
      starting = undefined;
    }
    if (stopping.signal.aborted) return;
    handle = opened;
    openedAt = now();
    answered = false;
    opening.reset();
    opened.onUrlChange((address) => {
      if (handle === opened) void inTurn(() => adopt(address));
    });
    await adopt(opened.publicUrl);
  };

  const check = async (): Promise<void> => {
    opening.tick();
    binding.tick();
    const ours = deps.open !== undefined && (await deps.stillOurs());
    if (ours && handle === undefined) {
      if (opening.due()) await open();
      return;
    }
    const address = await deps.address();
    if (address === undefined) return;
    if (await deps.answers(address)) {
      missed = 0;
      silent = 0;
      answered = true;
      freshReplaced = 0;
      if (told || (!bound && binding.due())) await bind(address);
      return;
    }
    missed += 1;
    silent += 1;
    if (silent >= TELL_AFTER && !told) {
      if (silent === TELL_AFTER) deps.warn(undefined, 'the public address does not answer, so calls may not arrive');
      await tell(WAY_IN_SILENT);
    }
    if (!ours) return;
    // An address that never answered is not one that lost the network: waiting does not bring it back.
    const fresh = !answered && freshReplaced < FRESH_REPLACEMENTS;
    const after = fresh ? FRESH_REPLACE_AFTER : REPLACE_AFTER;
    const every = fresh ? FRESH_REPLACE_EVERY_MS : REPLACE_EVERY_MS;
    if (missed < after || now() - openedAt < every) return;
    if ((await deps.liveCalls()) > 0) return;
    if (!answered) {
      freshReplaced += 1;
      deps.warn(undefined, 'the new public address never answered, so a new way in is opened');
    }
    const old = handle;
    handle = undefined;
    await old?.stop();
    await open();
  };

  const schedule = (): void => {
    if (stopping.signal.aborted) return;
    callOff = later(() => void inTurn(check).then(schedule), CHECK_EVERY_MS);
  };

  return {
    async start() {
      await inTurn(async () => {
        if (deps.open !== undefined && (await deps.stillOurs())) return open();
        const address = await deps.address();
        if (address !== undefined) await bind(address);
      });
      schedule();
    },
    check: () => inTurn(check),
    async stop() {
      if (stopping.signal.aborted) return;
      stopping.abort();
      callOff?.();
      const running = handle ?? (await starting?.catch(() => undefined));
      handle = undefined;
      await running?.stop();
    },
  };
}
