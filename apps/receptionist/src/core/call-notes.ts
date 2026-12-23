// The notes job (PANT-3308, s7-call-notes): writes the topic notes and action items of each call
// queued in `call_notes`, off the call, and keeps the answer for the operator. A failed try is
// counted and tried again next round; the third failure gives up and the row says so.
import type { LlmAdapter } from '@cardea/conversation';
import { writeNotes } from '../calls/notes.js';
import { createCallRecordsAccess } from '../calls/sqlite-store.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';

/** How many tries a call's notes get before the row is `failed`. */
export const NOTES_MAX_FAILURES = 3;

interface Dependencies {
  model(): Promise<LlmAdapter>;
  signal: AbortSignal;
}

export async function writeWaitingNotes(store: ReceptionistStore, deps: Dependencies): Promise<void> {
  const jobs = await store.all<{ call_id: string }>(
    "select n.call_id from call_notes n join calls c on c.id = n.call_id where n.state = 'waiting' order by c.ended_at",
  );
  const records = createCallRecordsAccess(store);
  for (const { call_id: id } of jobs) {
    if (deps.signal.aborted) return;
    const found = await records.getCall(id);
    if (!found) continue;
    try {
      const notes = await writeNotes(await deps.model(), found.turns, deps.signal);
      await store.run("update call_notes set state = 'written', result = ? where call_id = ? and state = 'waiting'", [
        JSON.stringify(notes),
        id,
      ]);
    } catch {
      // Never log provider errors: the count is the record of what went wrong.
      if (deps.signal.aborted) return;
      await store.run(
        `update call_notes set failures = failures + 1,
           state = case when failures + 1 >= ? then 'failed' else 'waiting' end
         where call_id = ? and state = 'waiting'`,
        [NOTES_MAX_FAILURES, id],
      );
    }
  }
}
