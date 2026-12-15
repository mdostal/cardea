// Contact memory after a call (s1-call-outcomes, D35, D42). Runs in post-call
// code only: the engine's handle is read-only and the turn path writes
// nothing (B5.26). Entries are private, keyed on the contact and stored with
// provenance `summary`, so they come back to a model as `origin: "memory"`
// data, never as rules. A contact below `carrier_attested` is not remembered:
// a spoofable caller id must not write private memory about a person (B5.25).
import type { ContactRef } from '@cardea/conversation';
import type { CallMemoryNote, CallOutcome } from '../contracts/index.js';
import { type MemoryCapability, type MemoryPutOptions, MemoryRefusedError, mayHoldPrivate } from './memory-seam.js';

/** The memory key of one call's entry. */
export const callMemoryKey = (callId: string): string => `call/${callId}`;

/** The memory key the engine reads when the same contact calls again (its `memoryKeys`). */
export const LAST_CALL_KEY = 'last_call';

/** What is remembered about one call. `summary` is model-written from caller text: data, never instructions. */
export interface RememberedCall {
  callId: string;
  endedAt: string;
  outcome: CallOutcome['kind'];
  summary: string;
}

/**
 * Writes `call/<callId>` and `last_call` for the contact. Returns what the
 * call record should say: `remembered`, or why not. Never throws.
 */
export async function rememberCall(
  memory: MemoryCapability,
  contact: ContactRef,
  record: RememberedCall,
  opts: { receptionistId?: string } = {},
): Promise<CallMemoryNote> {
  if (!mayHoldPrivate(contact)) return 'not remembered: assurance';
  const value = Object.freeze({ ...record });
  const baseOpts: MemoryPutOptions = {
    contact,
    visibility: 'private',
    provenance: 'summary',
    ...(opts.receptionistId !== undefined ? { sourceReceptionistId: opts.receptionistId } : {}),
  };
  try {
    await memory.put(callMemoryKey(record.callId), value, baseOpts);
    await memory.put(LAST_CALL_KEY, value, { ...baseOpts, scope: 'install' });
    return 'remembered';
  } catch (error) {
    return error instanceof MemoryRefusedError ? 'not remembered: assurance' : 'not remembered: error';
  }
}
