// Placeholder bookings and mail threads for the value rating tests (s21-value-rating, PANT-3402).
// Invented names and example.* domains only.
import type { LlmAdapter } from '@cardea/conversation';
import type { NewBookingRecord } from '../../src/booking/index.js';
import type { Store } from '../../src/store/sqlite.js';
import type { RequestKind } from '../../src/value/types.js';
import { bookingDb } from '../support/booking-store.js';

export const SLOT = '2099-03-02T15:00:00.000Z';

/** A model that answers the closed kind question with `answer`, and keeps every request it was sent. */
export function kindModel(answer: RequestKind | 'never' | 'throw' | { kind: string }) {
  const requests: unknown[] = [];
  const llm: LlmAdapter & { requests: unknown[] } = {
    id: 'llm.openai',
    requests,
    async generate(req: unknown) {
      requests.push(req);
      if (answer === 'never') return new Promise(() => undefined);
      if (answer === 'throw') throw new Error('model down');
      const value = typeof answer === 'string' ? { kind: answer } : answer;
      return { value, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'fake' } as never;
    },
  } as never;
  return llm;
}

export async function valueDb() {
  const { db, store } = await bookingDb();
  let n = 0;
  return {
    db,
    async booking(fields: Partial<NewBookingRecord> = {}) {
      const b = await store.create({
        eventTypeId: '101',
        slotStart: SLOT,
        state: 'booked',
        attendeeName: 'Avery Example',
        attendeeEmail: `avery${++n}@northwind.example`,
        attendeeTimeZone: 'UTC',
        note: 'We want to buy the yearly support plan for our team.',
        ...fields,
      });
      return b.id;
    },
  };
}

/** Stores a brief for a booked booking; `page` is the public page its company description came from. */
export async function giveBrief(db: Store, id: string, page: string | null) {
  const pub = page ? [{ claim: 'Company description: “A placeholder company.”', source: page }] : [];
  await db.run(
    'UPDATE booking_requests SET brief_public=?, brief_private=?, brief_slot=slot_start, brief_checked=? WHERE id=?',
    [JSON.stringify(pub), JSON.stringify(['Booking: placeholder']), Date.now(), id],
  );
}

export interface ThreadFields {
  channel?: string;
  thread: string;
  from: string;
  subject?: string;
  preview: string;
  route?: 'quarantine_scam' | 'rolodex_or_deflect' | 'request_context_first' | 'escalate_or_book';
  verified?: boolean;
  seller?: boolean;
  knownContact?: boolean;
}

export async function giveThread(db: Store, t: ThreadFields) {
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO inbound_threads (channel_id, thread_id, session_id, message_id, sender_address, sender_name, subject,
     preview, route, held, verified, seller, known_contact, signals_json, notes_json, received_at, triaged_at, messages)
     VALUES (?, ?, 'sess-1', '', ?, NULL, ?, ?, ?, 0, ?, ?, ?, '[]', '[]', ?, ?, 1)`,
    [
      t.channel ?? 'channel.gmail',
      t.thread,
      t.from,
      t.subject ?? null,
      t.preview,
      t.route ?? 'request_context_first',
      t.verified ? 1 : 0,
      t.seller ? 1 : 0,
      t.knownContact ? 1 : 0,
      now,
      now,
    ],
  );
}
