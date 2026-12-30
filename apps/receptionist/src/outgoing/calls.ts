// A finished call or meeting on the record (s46-record): when the other side spoke, that is something heard, dated at
// its end. What they gave of themselves on it (a mail address, a number) ties those addresses to them. Written in the
// call's own transaction. A text conversation is not written here: each of its messages is on record already.
import type { CallFacts } from '../calls/sqlite-store.js';
import type { MessageRecord } from '../contracts/index.js';
import type { Store } from '../store/sqlite.js';
import { emailsIn } from './channel.js';
import { addressIds, recordHeard, recordTie } from './record.js';

export async function recordConversation(
  tx: Store,
  salt: string,
  call: {
    sessionId: string;
    contactId: string;
    endedAt: string;
    facts: CallFacts;
    message?: MessageRecord | undefined;
    /** The other side said something, also when none of it was kept. */
    spoke: boolean;
  },
): Promise<void> {
  const { facts, message, contactId, endedAt } = call;
  const said = facts.turns.filter((turn) => turn.role === 'party').map((turn) => turn.text);
  if (message?.callbackNumber) await recordTie(tx, salt, contactId, { phone: message.callbackNumber }, endedAt);
  for (const email of new Set([...said, message?.note ?? ''].flatMap(emailsIn)))
    await recordTie(tx, salt, contactId, { email }, endedAt);
  if (facts.runtimeId === 'text' || !(call.spoke || said.length > 0)) return;

  const row = { channelId: facts.channelId, kind: 'call' as const, sessionId: call.sessionId, at: endedAt };
  await recordHeard(tx, salt, { ...row, contactId, ref: `call:${call.sessionId}` });
  if (facts.meeting === undefined) return;
  // A meeting is a contact of its own: it is also talk with the person it was booked for.
  const booked = await tx.all<{ contact: string | null; email: string | null }>(
    `select b.contact_id as contact, b.attendee_email as email from meetings m join booking_requests b
       on b.state = 'booked' and julianday(b.slot_start) = julianday(m.starts_at) where m.id = ?`,
    [facts.meeting.id],
  );
  for (const { contact, email } of booked) {
    const id = contact ?? addressIds(salt, { email })[0];
    if (id !== undefined) await recordHeard(tx, salt, { ...row, contactId: id, ref: `call:${call.sessionId}:${id}` });
  }
}
