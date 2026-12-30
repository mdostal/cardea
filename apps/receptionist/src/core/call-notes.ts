// The notes job (PANT-3308, s7-call-notes): writes the topic notes and action items of each call
// queued in `call_notes`, off the call, and keeps the answer for the operator. A failed try is
// counted and tried again next round; the third failure gives up and the row says so.
import type { LlmAdapter } from '@cardea/conversation';
import { addItems } from '../calls/action-items.js';
import { gapClock, gapsText, listGaps } from '../calls/gaps.js';
import { writeCallNotes } from '../calls/long-notes.js';
import type { CallNotes } from '../calls/notes.js';
import { createCallRecordsAccess } from '../calls/sqlite-store.js';
import { sourceOf } from '../meetings/transcripts/store.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';

/** How many tries a call's notes get before the row is `failed`. */
export const NOTES_MAX_FAILURES = 3;

/** Whether the call `c` is not of a meeting Cardea is still in, or on its way back into. */
export const NOT_RUNNING = `not exists (select 1 from meetings live
  where live.id = c.meeting_id and live.state in ('joining', 'in_meeting'))`;

interface Dependencies {
  model(): Promise<LlmAdapter>;
  signal: AbortSignal;
  /** Called once a call's notes are stored, to tell the operator (PANT-3400); never awaited for long. */
  written?(callId: string, notes: CallNotes): void;
}

export async function writeWaitingNotes(store: ReceptionistStore, deps: Dependencies): Promise<void> {
  // A meeting whose connection dropped may go on (PANT-4247): its one set of notes is written once it is over.
  const jobs = await store.all<{ call_id: string }>(
    `select n.call_id from call_notes n join calls c on c.id = n.call_id
       where n.state = 'waiting' and ${NOT_RUNNING} order by c.ended_at`,
  );
  const records = createCallRecordsAccess(store);
  for (const { call_id: id } of jobs) {
    if (deps.signal.aborted) return;
    const found = await records.getCall(id);
    if (!found) continue;
    try {
      const written = await writeCallNotes(await deps.model(), found.turns, deps.signal, found.call.startedAt);
      // What Cardea missed is said in fixed words, whatever the model wrote (PANT-4247).
      const missing = gapsText(await listGaps(store, id), gapClock(found.call.startedAt), await sourceOf(store, id));
      const notes = missing === '' ? written : { ...written, summary: `${written.summary} ${missing}`.trim() };
      // The action items get rows of their own in the same write (PANT-3658), where their ticks are kept.
      const stored = await store.transaction(async (tx) => {
        const written = await tx.run(
          "update call_notes set state = 'written', result = ? where call_id = ? and state = 'waiting'",
          [JSON.stringify(notes), id],
        );
        if (written.changes) await addItems(tx, id, notes.actions);
        return written;
      });
      if (stored.changes) deps.written?.(id, notes);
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
