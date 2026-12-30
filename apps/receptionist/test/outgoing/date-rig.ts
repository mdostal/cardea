// The rig of the date tests (s46-dates, PANT-4343): real files of a real install with two receptionists, the real gate;
// the calendars are the reader the running service would put in.
import { expect } from 'vitest';
import { createDateCheck } from '../../src/outgoing/date-check.js';
import { type DiaryPart, type DiaryRead, serveDiary } from '../../src/outgoing/diary.js';
import { freeDay } from '../../src/outgoing/free-day.js';
import { createGate } from '../../src/outgoing/gate.js';
import type { Outgoing } from '../../src/outgoing/message.js';
import { handOver } from '../../src/outgoing/permit.js';
import { personOf } from '../../src/outgoing/person.js';
import { addressIds, recordHeard } from '../../src/outgoing/record.js';
import { ensureContactSalt } from '../../src/store/contact-salt.js';
import type { ReceptionistStore } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { homeWith } from '../calls-store/fixtures.js';
import { onCleanup } from '../store/fixtures.js';
import type { Verdict } from './date-sentences.js';

export const MAIL = 'riley@example.com';
export const OTHER = 'sam@example.org';
// A Monday, 4 AM in the zone of a new receptionist (America/Chicago).
export const START = Date.parse('2026-03-02T10:00:00.000Z');
export const FREE: DiaryPart = { name: 'the calendar of studio (calendar.fake)', busy: [], meetings: [] };

export async function rig(parts: readonly DiaryPart[] | DiaryRead | undefined = [FREE], start = START) {
  const f = await homeWith(['studio', 'sales']);
  const store = await f.stores.get(f.slugs.studio as Slug);
  const other = await f.stores.get(f.slugs.sales as Slug);
  const salt = await ensureContactSalt(store);
  const time = { now: start };
  const reads: { from: string; to: string }[] = [];
  if (parts !== undefined)
    onCleanup(
      serveDiary(f.home, async (window, signal) => {
        reads.push(window);
        return typeof parts === 'function' ? parts(window, signal) : parts;
      }),
    );
  const [id = ''] = addressIds(salt, { email: MAIL });
  const left: string[] = [];
  let n = 0;
  const tick = () => {
    time.now += 60_000;
    return new Date(time.now).toISOString();
  };
  const heard = (words: string | undefined, on: ReceptionistStore = store) =>
    recordHeard(on, salt, {
      contactId: id,
      channelId: 'channel.slack',
      threadId: 'D1',
      ref: `m${++n}`,
      at: tick(),
      ...(words === undefined ? {} : { words }),
    });
  const send = (text: string, more: Partial<Outgoing> & { automatic?: boolean } = {}, waitMs = 200) => {
    const message = {
      purpose: 'reply',
      channelId: 'channel.slack',
      thread: 'D1',
      text,
      // As the services do: the record keeps what left, so that a later message is held to it.
      words: text,
      to: { emails: [MAIL] },
      seenAt: tick(),
      ...more,
    } as Outgoing;
    return createGate(store, {
      salt,
      now: () => time.now,
      wait: async () => {},
      tell: () => {},
      calendarWaitMs: waitMs,
    }).send(message, async (permit) => {
      await handOver(permit, {
        thread: 'D1',
        text: message.text,
        ...(message.to.emails ? { recipients: [MAIL] } : {}),
      });
      left.push(message.text);
    });
  };
  const why = (text: string, more?: Parameters<typeof send>[1], waitMs?: number) =>
    send(text, more, waitMs).then(
      () => 'it left',
      (error: Error) => error.message,
    );
  const booking = async (start: string, end: string, email = MAIL) => {
    await store.run(
      `insert into booking_requests (id, contact_id, event_type_id, attendee_name, attendee_time_zone, attendee_email, slot_start, slot_end, state, created_at, updated_at)
       values (?, null, 't1', 'Riley', 'America/Chicago', ?, ?, ?, 'booked', ?, ?)`,
      [`req_${++n}`, email, start, end, tick(), tick()],
    );
  };
  const look = async (text: string) => {
    const files = [{ receptionistId: store.receptionistId, db: store }];
    const person = await personOf(files, salt, [id], [MAIL]);
    return createDateCheck(text, { home: f.home }).look(files, [person], [MAIL], time.now);
  };
  const ask = (words: string) => freeDay(store, { contactId: id, words, salt, now: time.now, waitMs: 100 });
  return { ...f, ask, look, store, other, salt, time, reads, left, heard, send, why, booking, tick, id };
}

export type Rig = Awaited<ReturnType<typeof rig>>;

export const TUESDAY = { start: '2026-03-10T19:00:00.000Z', end: '2026-03-10T20:00:00.000Z' };
export const HALF = { start: '2026-03-10T19:00:00.000Z', end: '2026-03-10T19:30:00.000Z' };

export async function said(r: Rig, lines: readonly string[]) {
  for (const line of lines)
    if (line.startsWith('> ')) await r.send(line.slice(2), { purpose: 'operator' });
    else await r.heard(line);
}
export async function agreed(r: Rig) {
  await r.heard('Could we talk Tuesday 10 March at 2 PM?');
  expect(await r.why('Tuesday 10 March at 2 PM works for us.')).toBe('it left');
}
export async function judged(r: Rig, verdict: Verdict, text: string, more: Record<string, unknown> = {}) {
  if (verdict === 'leave') return expect(await r.why(text, more)).toBe('it left');
  // By itself first: a setting that sends is no reason to look less closely.
  const alone = await r.why(text, { ...more, automatic: true, to: { contactIds: [r.id] } });
  const asked = await r.why(text, more);
  expect([alone, asked]).toEqual([expect.stringMatching(/^Not sent/), expect.stringMatching(/^Not sent: /)]);
  expect(asked).toMatch(/The text|This person asked/i);
  expect(asked).not.toMatch(/came in|no answer yet/);
}
export const names = (rows: readonly (readonly [Verdict, ...unknown[]])[]) =>
  rows.map((row) => [`must ${row[0]}: ${JSON.stringify(row.slice(1, 3)).slice(1, -1)}`, row] as const);
