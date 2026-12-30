// The notes job (PANT-3308, s7-call-notes): writes the topic notes and action items of each call
// queued in `call_notes`, off the call, and keeps the answer for the operator. A failed try is
// counted and tried again next round; the third failure gives up and the row says so.
import type { LlmAdapter } from '@cardea/conversation';
import { addItems } from '../calls/action-items.js';
import { gapClock, gapsText, listGaps } from '../calls/gaps.js';
import { writeCallNotes } from '../calls/long-notes.js';
import type { CallNotes } from '../calls/notes.js';
import { sourceOf } from '../calls/sourced.js';
import { createCallRecordsAccess } from '../calls/sqlite-store.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Store } from '../store/sqlite.js';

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

/** The lines of a call as they are now, to tell whether they changed. */
const linesOf = async (db: Pick<Store, 'all'>, callId: string): Promise<string> =>
  JSON.stringify(
    await db.all('select idx, role, text, speaker from call_turns where call_id = ? order by idx', [callId]),
  );

export async function writeWaitingNotes(store: ReceptionistStore, deps: Dependencies): Promise<void> {
  // A meeting whose connection dropped may go on (PANT-4247): its one set of notes is written once it is over.
  const jobs = await store.all<{ call_id: string }>(
    `select n.call_id from call_notes n join calls c on c.id = n.call_id
       where n.state = 'waiting' and ${NOT_RUNNING} order by c.ended_at`,
  );
  const records = createCallRecordsAccess(store);
  for (const { call_id: id } of jobs) {
    if (deps.signal.aborted) return;
    const made = await linesOf(store, id);
    const found = await records.getCall(id);
    if (!found) continue;
    try {
      const written = await writeCallNotes(await deps.model(), found.turns, deps.signal, found.call.startedAt);
      // What Cardea missed is said in fixed words, whatever the model wrote (PANT-4247).
      const missing = gapsText(await listGaps(store, id), gapClock(found.call.startedAt), await sourceOf(store, id));
      const notes = missing === '' ? written : { ...written, summary: `${written.summary} ${missing}`.trim() };
      // The action items get rows of their own in the same write (PANT-3658), where their ticks are kept.
      const stored = await store.transaction(async (tx) => {
        const before = await tx.get<{ result: string | null }>(
          "select result from call_notes where call_id = ? and state = 'waiting'",
          [id],
        );
        // A line came or was taken away while the model wrote: these notes are of something else. Made again next round.
        if (before === undefined || (await linesOf(tx, id)) !== made) return false;
        await tx.run("update call_notes set state = 'written', result = ? where call_id = ?", [
          JSON.stringify(notes),
          id,
        ]);
        if (before.result !== null) {
          // They take the place of older ones, and go out once more to where the operator has them sent.
          await tx.run('delete from call_action_items where call_id = ?', [id]);
          await tx.run(
            `update note_deliveries set calls = max(calls - 1, 0)
               where meeting_id = (select meeting_id from calls where id = ?)`,
            [id],
          );
        }
        await addItems(tx, id, notes.actions);
        return true;
      });
      if (stored) deps.written?.(id, notes);
    } catch {
      // Never log provider errors: the count is the record of what went wrong.
      if (deps.signal.aborted) return;
      // Older notes that were to be written again are better than none.
      await store.run(
        `update call_notes set failures = failures + 1, state = case when failures + 1 < ? then 'waiting'
             when result is null then 'failed' else 'written' end
         where call_id = ? and state = 'waiting'`,
        [NOTES_MAX_FAILURES, id],
      );
    }
  }
}
