// Calls Cardea never saw (PANT-3654). While Cardea could not be reached, a caller got nothing from it and left no
// trace here. When the number is bound again at start, the phone company's list of incoming calls the number did not
// answer is read from the later of the time the number was connected and the end of the last check, so a call from
// before Cardea had the number is never shown. Each one is kept as an `unseen` missed call under the phone company's
// own call id, which keeps it to one row however often the list is read and leaves a busy answer, kept under the same
// id, as it is. A call the fallback address answered was answered, so it is not counted.
//
// Only a phone company whose numbers adapter has `incomingSince` is read; for the others nothing changes. A failed
// read leaves the last check where it was, so the next start reads the same stretch again. No number is logged: the
// caller's number becomes a contact id here and is kept for the operator (D157), as on a call Cardea answered.
import { phoneContact } from '../adapters/channel/phone-twilio/handlers.js';
import { recordMissedCall } from '../calls/sqlite-store.js';
import { callerNumberOf } from '../contracts/caller-number.js';
import type { NumbersAdapter } from '../contracts/numbers.js';
import type { HomePath } from '../home/resolve.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import { openReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { markMissedChecked, type PhoneEntry } from './lines.js';

export interface UnseenDeps {
  home: HomePath;
  numbers: Pick<NumbersAdapter, 'incomingSince'>;
  /** Tells the operator of a call that was kept (a `missed` push). */
  missed?(slug: Slug, callId: string): void;
  now?(): number;
}

/** Reads the phone company's list for `line` and keeps every call Cardea never saw; returns how many were new. */
export async function checkUnseen(
  deps: UnseenDeps,
  line: Pick<
    PhoneEntry,
    'line_id' | 'number' | 'provider_id' | 'target' | 'channel' | 'connected_at' | 'missed_checked_at'
  >,
): Promise<number> {
  const now = (deps.now ?? Date.now)();
  const { incomingSince } = deps.numbers;
  if (incomingSince === undefined || line.target === null) return 0;
  const from = Math.max(line.connected_at ?? 0, line.missed_checked_at ?? 0);
  // A number connected before PANT-3654 has no start: its checks begin now, never with older calls.
  if (from === 0) {
    await markMissedChecked(deps.home, line.number, now);
    return 0;
  }
  const calls = await incomingSince.call(deps.numbers, line.provider_id, from);
  const slug = line.target;
  const kept: string[] = [];
  const file = await openReceptionistFile(deps.home, slug);
  try {
    const salt = await ensureContactSalt(file.store);
    for (const call of calls) {
      if (Date.parse(call.endedAt) < from) continue;
      const { contactId } = phoneContact({
        salt,
        from: call.from,
        stirVerstat: undefined,
        signatureValid: true,
        callSid: call.carrierCallId,
      });
      const added = await recordMissedCall(file.store, {
        callId: call.carrierCallId,
        carrierCallId: call.carrierCallId,
        contactId,
        kind: 'unseen',
        startedAt: call.startedAt,
        endedAt: call.endedAt,
        channelId: line.channel,
        ends: { from: callerNumberOf(call.from), line: line.line_id },
      });
      if (added) kept.push(call.carrierCallId);
    }
  } finally {
    await file.close();
  }
  await markMissedChecked(deps.home, line.number, now);
  for (const callId of kept) deps.missed?.(slug, callId);
  return kept.length;
}
