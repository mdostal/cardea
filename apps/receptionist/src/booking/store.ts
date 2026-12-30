// Storage for booking requests and Cardea-made bookings (d4-booking-contract, D4.16).
// Schema is created by migration 0019_booking_requests.sql (links: 0028_booking_links.sql); kept in the receptionist's own SQLite
// database so receptionists never share records (D10).

import { randomUUID } from 'node:crypto';
import type { SendPermit } from '../contracts/outgoing.js';
import { calendarWrite } from '../outgoing/calendar.js';
import type { OutgoingTo } from '../outgoing/message.js';
import type { Store } from '../store/sqlite.js';

export const BOOKING_STATES = [
  'requested',
  'booking',
  'booked',
  'refused',
  'cancelled',
  'link_sent',
  'link_failed',
  // A request nobody answered before its time came: it can no longer be approved (PANT-3416).
  'expired',
] as const;
export type BookingState = (typeof BOOKING_STATES)[number];

/** Who asked for the meeting: a caller on a call, or the operator (`booking.create`, PANT-2718). */
export const BOOKING_ORIGINS = ['caller', 'operator'] as const;
export type BookingOrigin = (typeof BOOKING_ORIGINS)[number];

export interface StoredGuest {
  name: string;
  email: string;
}

export interface StoredBooking {
  id: string;
  contactId: string | null;
  eventTypeId: string;
  slotStart: string;
  slotEnd: string | null;
  state: BookingState;
  providerBookingId: string | null;
  attendeeName: string;
  attendeeEmail: string | null;
  attendeePhone: string | null;
  attendeeTimeZone: string;
  note: string | null;
  title: string | null;
  guests: StoredGuest[];
  /** True or false when the request said; null when the receptionist's setting decides. */
  meetingLink: boolean | null;
  meetingUrl: string | null;
  origin: BookingOrigin;
  /** The one-use booking link sent to the caller (states `link_sent`, `link_failed`). */
  move?: { id: string; from: string };
  linkUrl: string | null;
  linkExpiresAt: string | null;
  /** The person's first booking on a setup link: the setup interview (S16-11). */
  intakeCall: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NewBookingRecord {
  contactId?: string;
  eventTypeId: string;
  slotStart: string;
  slotEnd?: string;
  state: 'requested' | 'booking' | 'booked' | 'link_sent' | 'link_failed';
  providerBookingId?: string;
  attendeeName: string;
  attendeeEmail?: string;
  attendeePhone?: string;
  attendeeTimeZone: string;
  note?: string;
  title?: string;
  guests?: readonly StoredGuest[];
  meetingLink?: boolean;
  origin?: BookingOrigin;
  move?: { id: string; from: string };
  linkUrl?: string;
  linkExpiresAt?: string;
  intakeCall?: boolean;
  now?: string;
}

interface BookingRow {
  id: string;
  contact_id: string | null;
  event_type_id: string;
  slot_start: string;
  slot_end: string | null;
  state: string;
  provider_booking_id: string | null;
  attendee_name: string;
  attendee_email: string | null;
  attendee_phone: string | null;
  attendee_time_zone: string;
  note: string | null;
  title: string | null;
  guests_json: string | null;
  meeting_link: number | null;
  meeting_url: string | null;
  origin: string | null;
  move_of: string | null;
  move_from: string | null;
  link_url: string | null;
  link_expires_at: string | null;
  intake_call: number | null;
  created_at: string;
  updated_at: string;
}

function guestsOf(raw: string | null): StoredGuest[] {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (g): g is StoredGuest =>
        typeof g === 'object' && g !== null && typeof g.name === 'string' && typeof g.email === 'string',
    );
  } catch {
    return [];
  }
}

function toRecord(row: BookingRow): StoredBooking {
  return {
    id: row.id,
    contactId: row.contact_id,
    eventTypeId: row.event_type_id,
    slotStart: row.slot_start,
    slotEnd: row.slot_end,
    state: row.state as BookingState,
    providerBookingId: row.provider_booking_id,
    attendeeName: row.attendee_name,
    attendeeEmail: row.attendee_email,
    attendeePhone: row.attendee_phone,
    attendeeTimeZone: row.attendee_time_zone,
    note: row.note,
    title: row.title,
    guests: guestsOf(row.guests_json),
    meetingLink: row.meeting_link === null ? null : row.meeting_link === 1,
    meetingUrl: row.meeting_url,
    origin: row.origin === 'operator' ? 'operator' : 'caller',
    ...(row.move_of ? { move: { id: row.move_of, from: row.move_from ?? '' } } : {}),
    linkUrl: row.link_url ?? null,
    linkExpiresAt: row.link_expires_at ?? null,
    intakeCall: row.intake_call === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** A provider is given ten seconds; a claim older than this is not being booked any more. */
export const STUCK_AFTER_MS = 60_000;

export interface BookingStore {
  /** Every write to the calendar service goes through here (s46-gate): never stopped, always on the record. */
  outgoing<T>(
    act: 'book' | 'move' | 'cancel' | 'link',
    of: unknown,
    to: OutgoingTo,
    call: (permit: SendPermit) => Promise<T>,
  ): Promise<T>;
  upcoming(contactId: string, eventTypeId: string, now: number): Promise<StoredBooking | undefined>;
  create(record: NewBookingRecord): Promise<StoredBooking>;
  get(id: string): Promise<StoredBooking | undefined>;
  list(limit?: number): Promise<StoredBooking[]>;
  /** Atomically transitions `requested` -> `booking` so concurrent approvals never double-book. */
  claimForBooking(id: string, email?: string, now?: string): Promise<boolean>;
  /** Transitions `booking` -> `booked` with the provider booking id. */
  finishBooking(
    id: string,
    providerBookingId: string,
    now?: string,
    meetingUrl?: string,
  ): Promise<StoredBooking | undefined>;
  /** Records a booking moved at the provider: the new time, and the new provider id when it changed. */
  markRescheduled(
    id: string,
    change: { slotStart: string; slotEnd?: string; providerBookingId: string; meetingUrl?: string },
    now?: string,
  ): Promise<StoredBooking | undefined>;
  /** Releases a `booking` claim back to `requested` when the provider call fails. */
  releaseBookingClaim(id: string, now?: string): Promise<void>;
  /** Removes a claim whose time was taken: the caller is offered another one. */
  dropClaim(id: string): Promise<void>;
  /** Refuses a request, or a claim nobody has finished for `STUCK_AFTER_MS`. */
  markRefused(id: string, now?: string): Promise<StoredBooking | undefined>;
  markCancelled(id: string, now?: string): Promise<StoredBooking | undefined>;
  /** Marks every unanswered request whose time has come `expired`; returns how many changed (PANT-3416). */
  expirePast(now?: string): Promise<number>;
  /**
   * The times held by requests still waiting for the operator's yes, and by bookings under way, that end after
   * `now` (PANT-3423): never offered to another caller while they are held.
   */
  heldTimes(now: string): Promise<Array<{ start: string; end: string | null }>>;
  countBookedOnDay(utcDatePrefix: string): Promise<number>;
  /** The provider's ids of the events booked and not cancelled: what the meetings sync takes as booked here (PANT-3220). */
  bookedEventIds(): Promise<Set<string>>;
  /** The contact a booked event was booked for, by the provider's id of the event (PANT-3387); none for an operator's. */
  contactOfBookedEvent(providerBookingId: string): Promise<string | undefined>;
  /** Whether this address already has an intake call that was not refused or cancelled. */
  hasIntakeCall(email: string): Promise<boolean>;
}

export async function openBookingStore(store: Store): Promise<BookingStore> {
  const get = async (id: string): Promise<StoredBooking | undefined> => {
    const row = await store.get<BookingRow>('SELECT * FROM booking_requests WHERE id = ?', [id]);
    return row ? toRecord(row) : undefined;
  };

  return {
    outgoing: (act, of, to, call) => calendarWrite(store, act, of, to, call),
    async upcoming(contactId, eventTypeId, now) {
      const rows = await store.all<BookingRow>(
        `SELECT * FROM booking_requests WHERE contact_id=? AND origin='caller'
        AND state='booked' AND provider_booking_id IS NOT NULL AND event_type_id=?
        AND julianday(slot_start)>julianday(?) LIMIT 2`,
        [contactId, eventTypeId, new Date(now).toISOString()],
      );
      return rows.length === 1 && rows[0] ? toRecord(rows[0]) : undefined;
    },
    async create(record: NewBookingRecord): Promise<StoredBooking> {
      const id = `bk_${randomUUID().slice(0, 12)}`;
      const now = record.now ?? new Date().toISOString();
      await store.run(
        `INSERT INTO booking_requests (
          id, contact_id, event_type_id, slot_start, slot_end, state, provider_booking_id,
          attendee_name, attendee_email, attendee_phone, attendee_time_zone, note,
          title, guests_json, meeting_link, origin,
          move_of, move_from, link_url, link_expires_at, intake_call, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          record.contactId ?? null,
          record.eventTypeId,
          record.slotStart,
          record.slotEnd ?? null,
          record.state,
          record.providerBookingId ?? null,
          record.attendeeName,
          record.attendeeEmail ?? null,
          record.attendeePhone ?? null,
          record.attendeeTimeZone,
          record.note ?? null,
          record.title ?? null,
          record.guests && record.guests.length > 0 ? JSON.stringify(record.guests) : null,
          record.meetingLink === undefined ? null : record.meetingLink ? 1 : 0,
          record.origin ?? 'caller',
          record.move?.id ?? null,
          record.move?.from ?? null,
          record.linkUrl ?? null,
          record.linkExpiresAt ?? null,
          record.intakeCall ? 1 : 0,
          now,
          now,
        ],
      );
      const created = await get(id);
      if (!created) throw new Error('Failed to read back created booking record.');
      return created;
    },

    get,

    async list(limit = 50): Promise<StoredBooking[]> {
      const rows = await store.all<BookingRow>('SELECT * FROM booking_requests ORDER BY created_at DESC LIMIT ?', [
        limit,
      ]);
      return rows.map(toRecord);
    },

    async claimForBooking(id: string, email?: string, now = new Date().toISOString()): Promise<boolean> {
      const res = await store.run(
        `UPDATE booking_requests SET state = 'booking', attendee_email = coalesce(?, attendee_email), updated_at = ?
         WHERE id = ? AND state = 'requested'`,
        [email ?? null, now, id],
      );
      return res.changes === 1;
    },

    async finishBooking(
      id: string,
      providerBookingId: string,
      now = new Date().toISOString(),
      meetingUrl?: string,
    ): Promise<StoredBooking | undefined> {
      const res = await store.run(
        `UPDATE booking_requests SET state = 'booked', provider_booking_id = ?, meeting_url = coalesce(?, meeting_url),
         updated_at = ? WHERE id = ? AND state = 'booking'`,
        [providerBookingId, meetingUrl ?? null, now, id],
      );
      if (res.changes === 0) return undefined;
      return get(id);
    },

    async markRescheduled(id, change, now = new Date().toISOString()): Promise<StoredBooking | undefined> {
      const res = await store.run(
        `UPDATE booking_requests SET slot_start = ?, slot_end = ?, provider_booking_id = ?,
         meeting_url = coalesce(?, meeting_url), updated_at = ? WHERE id = ? AND state = 'booked'`,
        [change.slotStart, change.slotEnd ?? null, change.providerBookingId, change.meetingUrl ?? null, now, id],
      );
      if (res.changes === 0) return undefined;
      return get(id);
    },

    async releaseBookingClaim(id: string, now = new Date().toISOString()): Promise<void> {
      await store.run(
        `UPDATE booking_requests SET state = 'requested', updated_at = ?
         WHERE id = ? AND state = 'booking'`,
        [now, id],
      );
    },

    async dropClaim(id: string): Promise<void> {
      await store.run(`DELETE FROM booking_requests WHERE id = ? AND state = 'booking'`, [id]);
    },

    async markRefused(id: string, now = new Date().toISOString()): Promise<StoredBooking | undefined> {
      const res = await store.run(
        `UPDATE booking_requests SET state = 'refused', updated_at = ?
         WHERE id = ? AND (state = 'requested' OR (state = 'booking' AND updated_at <= ?))`,
        [now, id, new Date(Date.parse(now) - STUCK_AFTER_MS).toISOString()],
      );
      if (res.changes === 0) return undefined;
      return get(id);
    },

    async markCancelled(id: string, now = new Date().toISOString()): Promise<StoredBooking | undefined> {
      const res = await store.run(
        `UPDATE booking_requests SET state = 'cancelled', updated_at = ?
         WHERE id = ? AND state = 'booked'`,
        [now, id],
      );
      if (res.changes === 0) return undefined;
      return get(id);
    },

    async expirePast(now = new Date().toISOString()): Promise<number> {
      const res = await store.run(
        `UPDATE booking_requests SET state = 'expired', updated_at = ?
         WHERE state = 'requested' AND julianday(slot_start) <= julianday(?)`,
        [now, now],
      );
      return res.changes;
    },

    async heldTimes(now: string): Promise<Array<{ start: string; end: string | null }>> {
      const rows = await store.all<{ slot_start: string; slot_end: string | null }>(
        `SELECT slot_start, slot_end FROM booking_requests
         WHERE state IN ('requested', 'booking') AND julianday(coalesce(slot_end, slot_start)) > julianday(?)`,
        [now],
      );
      return rows.map((row) => ({ start: row.slot_start, end: row.slot_end }));
    },

    async countBookedOnDay(utcDatePrefix: string): Promise<number> {
      const row = await store.get<{ count: number }>(
        `SELECT COUNT(*) AS count FROM booking_requests
         WHERE state = 'booked' AND created_at LIKE ?`,
        [`${utcDatePrefix}%`],
      );
      return row?.count ?? 0;
    },

    async bookedEventIds(): Promise<Set<string>> {
      const rows = await store.all<{ provider_booking_id: string }>(
        "SELECT provider_booking_id FROM booking_requests WHERE state = 'booked' AND provider_booking_id IS NOT NULL",
      );
      return new Set(rows.map((row) => row.provider_booking_id));
    },

    async contactOfBookedEvent(providerBookingId: string): Promise<string | undefined> {
      const row = await store.get<{ contact_id: string | null }>(
        "SELECT contact_id FROM booking_requests WHERE state = 'booked' AND provider_booking_id = ? LIMIT 1",
        [providerBookingId],
      );
      return row?.contact_id ?? undefined;
    },

    async hasIntakeCall(email: string): Promise<boolean> {
      const row = await store.get<{ found: number }>(
        `SELECT 1 AS found FROM booking_requests WHERE intake_call = 1 AND lower(attendee_email) = lower(?)
         AND state NOT IN ('refused', 'cancelled', 'expired') LIMIT 1`,
        [email],
      );
      return row !== undefined;
    },
  };
}
