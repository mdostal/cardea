// The second source of a call's number check (PANT-4167). When the signed callback of a call did not say whether the
// phone network checked the caller's number, the carrier's record of the finished call is read, a few times, since it
// is written a moment after the call ends. What it says goes into the operator's record only: the conversation is
// over, and the caller's assurance, and so memory, stay as they were.
import { setTimeout as pause } from 'node:timers/promises';
import type { NumberCheck } from '../contracts/index.js';
import type { NumbersAdapter } from '../contracts/numbers.js';
import type { HomePath } from '../home/resolve.js';
import { openReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';

const PAUSES_MS = [5000, 30_000, 120_000];

export interface LateCheckDeps {
  home: HomePath;
  slug: Slug;
  numbers: Pick<NumbersAdapter, 'numberCheckOf'>;
  /** Ends the waiting when the receptionist's phone closes: nothing is asked or written after that. */
  signal?: AbortSignal;
  /** Test seam; in production it never keeps the process alive. */
  sleep?(ms: number, signal?: AbortSignal): Promise<void>;
}

const rest = (ms: number, signal?: AbortSignal) =>
  pause(ms, undefined, { ref: false, ...(signal && { signal }) }).catch(() => undefined);

/** Reads the carrier's record of the call and keeps what it says; the last failure to read is thrown. */
export async function fillNumberCheck(
  { home, slug, numbers, signal, sleep = rest }: LateCheckDeps,
  callId: string,
  carrierCallId: string,
): Promise<NumberCheck | undefined> {
  if (numbers.numberCheckOf === undefined) return undefined;
  let found: NumberCheck | undefined;
  let failure: unknown;
  for (const ms of PAUSES_MS) {
    await sleep(ms, signal);
    if (signal?.aborted) return undefined;
    try {
      failure = undefined;
      found = await numbers.numberCheckOf(carrierCallId);
    } catch (error) {
      failure = error;
    }
    if (found !== undefined) break;
  }
  if (signal?.aborted) return undefined;
  if (failure !== undefined) throw failure;
  if (found === undefined || found === 'unchecked') return found;
  const file = await openReceptionistFile(home, slug);
  try {
    await file.store.run(
      "update calls set number_check = ? where id = ? and (number_check is null or number_check = 'unchecked')",
      [found, callId],
    );
  } finally {
    await file.close();
  }
  return found;
}
