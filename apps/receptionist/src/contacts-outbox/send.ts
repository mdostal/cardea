// Sending one outbox row to the contact book (PANT-2881, D81). A send never throws for a sink that
// fails: the row is marked `failed` with a short code and stays retryable, and the caller (a finished
// call, the operator's `send`) goes on. A retry is idempotent because the sink's own key is the row's
// `idempotency_key` (`cardea:<install>:<kind>:<ref>:<contact>`): the same conversation reaches the sink
// as the same record, and a row already `sent` is never offered again.
import type { ContactsSink } from '../contracts/contacts-sink.js';
import type { Store } from '../store/sqlite.js';
import { markFailed, markSent, type OutboxRow } from './store.js';

/** A sink that has not answered by then is a failed send; its late answer is harmless (same key). */
export const SEND_TIMEOUT_MS = 30_000;

export type SendResult =
  | { id: string; result: 'sent'; status: 'created' | 'updated' | 'unchanged' }
  | { id: string; result: 'already_sent' }
  | { id: string; result: 'failed'; error: string }
  | { id: string; result: 'refused'; reason: string };

/** What is kept of a sink's failure: its class name only, since its message may hold anything. */
export function failureCode(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  return /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name) ? `sink_error: ${name}` : 'sink_error';
}

export async function sendRow(
  db: Store,
  row: OutboxRow,
  sink: ContactsSink,
  adapter: string,
  now: () => string,
  opts: { timeoutMs?: number; warn?: (error: unknown, message: string) => void } = {},
): Promise<SendResult> {
  if (row.state === 'sent') return { id: row.id, result: 'already_sent' };
  if (row.state === 'dropped') return { id: row.id, result: 'refused', reason: 'it was dropped' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = await Promise.race([
      sink.propose(row.proposal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), opts.timeoutMs ?? SEND_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
    if (answer.status === 'not_kept') {
      await markFailed(db, row.id, 'The contact book kept nothing.', now());
      return { id: row.id, result: 'failed', error: 'The contact book kept nothing.' };
    }
    await markSent(db, row.id, { adapter, record: answer.id, status: answer.status }, now());
    return { id: row.id, result: 'sent', status: answer.status };
  } catch (error) {
    opts.warn?.(error, 'a contact proposal could not be sent');
    const code = error instanceof Error && error.message === 'timeout' ? 'timeout' : failureCode(error);
    await markFailed(db, row.id, code, now());
    return { id: row.id, result: 'failed', error: code };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
