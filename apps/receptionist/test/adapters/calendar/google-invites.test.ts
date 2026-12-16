// PANT-2718 — Google booking sends real invitations: `sendUpdates=all` on insert, move and delete, a
// Meet link by default (`conferenceDataVersion=1` and a `hangoutsMeet` create request), the title and
// description from the request, and every attendee invited.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import {
  createGoogleSecondaryBookingAdapter,
  GOOGLE_SEND_UPDATES,
  GOOGLE_TOKEN_URL,
  googleEventBody,
} from '../../../src/adapters/calendar/google/index.js';
import type { FetchLike } from '../../../src/adapters/calendar/ics-feed/index.js';
import { CLIENT_ID } from '../../support/fake-google-calendar.js';

interface Call {
  method: string;
  url: URL;
  body: unknown;
}

const json = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

/** A Google stand-in that records each call; `busy` is what free/busy reports. */
function fakeGoogle(busy: { start: string; end: string }[] = []) {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    if (String(input) === GOOGLE_TOKEN_URL) return json({ access_token: 'token', expires_in: 3599 });
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    if (url.pathname.endsWith('/freeBusy')) {
      const ids = (body as { items: { id: string }[] }).items.map((i) => i.id);
      return json({ calendars: Object.fromEntries(ids.map((id) => [id, { busy }])) });
    }
    if (method === 'DELETE') return new Response(null, { status: 204 });
    if (method === 'GET') {
      return json({
        id: 'evt-1',
        status: 'confirmed',
        start: { dateTime: '2026-12-15T14:00:00.000Z' },
        end: { dateTime: '2026-12-15T14:30:00.000Z' },
      });
    }
    const sent = body as { start: { dateTime: string }; end: { dateTime: string } };
    return json({
      id: 'evt-1',
      status: 'confirmed',
      start: sent.start,
      end: sent.end,
      hangoutLink: 'https://meet.google.com/abc-defg-hij',
    });
  };
  const adapter = createGoogleSecondaryBookingAdapter({
    clientId: CLIENT_ID,
    clientSecret: async () => Secret.of('client-secret'),
    refreshToken: async () => Secret.of('refresh-token'),
    fetchImpl,
    calendarId: 'alpha@group.calendar.google.com',
    receptionistSlug: 'alpha',
    slotMinutes: 30,
  });
  return { adapter, calls };
}

const signal = () => AbortSignal.timeout(5_000);
const slot = { eventTypeId: 'google-secondary-30m', start: '2026-12-15T14:00:00.000Z' };

describe('PANT-2718 Google invitations', () => {
  it('inserts with sendUpdates=all, a Meet create request, the title, the note and every attendee', async () => {
    const { adapter, calls } = fakeGoogle();
    const booked = await adapter.book(
      {
        slot,
        attendee: { name: 'Alex Example', email: 'alex@example.com', timeZone: 'UTC' },
        title: 'Planning',
        note: 'Agenda: the launch',
        guests: [
          { name: 'Sam Example', email: 'sam@example.com' },
          { name: 'Alex again', email: 'ALEX@example.com' },
        ],
      },
      signal(),
    );
    const insert = calls.find((c) => c.method === 'POST' && c.url.pathname.endsWith('/events'));
    expect(insert).toBeDefined();
    expect(insert!.url.searchParams.get('sendUpdates')).toBe('all');
    expect(GOOGLE_SEND_UPDATES).toBe('all');
    expect(insert!.url.searchParams.get('conferenceDataVersion')).toBe('1');
    const body = insert!.body as Record<string, any>;
    expect(body.summary).toBe('Planning');
    expect(body.description).toBe('Agenda: the launch');
    expect(body.attendees).toEqual([
      { email: 'alex@example.com', displayName: 'Alex Example' },
      { email: 'sam@example.com', displayName: 'Sam Example' },
    ]);
    expect(body.conferenceData.createRequest.conferenceSolutionKey).toEqual({ type: 'hangoutsMeet' });
    expect(typeof body.conferenceData.createRequest.requestId).toBe('string');
    expect(booked.meetingUrl).toBe('https://meet.google.com/abc-defg-hij');
  });

  it('leaves the Meet link out when the request says no', async () => {
    const { adapter, calls } = fakeGoogle();
    await adapter.book(
      { slot, attendee: { name: 'Alex Example', email: 'alex@example.com', timeZone: 'UTC' }, meetingLink: false },
      signal(),
    );
    const insert = calls.find((c) => c.method === 'POST' && c.url.pathname.endsWith('/events'))!;
    expect(insert.url.searchParams.get('sendUpdates')).toBe('all');
    expect(insert.url.searchParams.has('conferenceDataVersion')).toBe(false);
    expect((insert.body as Record<string, unknown>).conferenceData).toBeUndefined();
  });

  it('names a meeting with no title after the attendee', () => {
    const body = googleEventBody(
      { slot, attendee: { name: 'Alex Example', timeZone: 'UTC' } },
      '2026-12-15T14:30:00.000Z',
      false,
    ) as Record<string, unknown>;
    expect(body.summary).toBe('Meeting with Alex Example');
  });

  it('cancels with sendUpdates=all so the attendees are told', async () => {
    const { adapter, calls } = fakeGoogle();
    await adapter.cancel('evt-1', signal());
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('DELETE');
    expect(calls[0]!.url.pathname.endsWith('/events/evt-1')).toBe(true);
    expect(calls[0]!.url.searchParams.get('sendUpdates')).toBe('all');
  });

  it('moves an event with a PATCH and sendUpdates=all, ignoring its own busy time', async () => {
    // The event's own half hour is busy; the new time overlaps it and is still free to move into.
    const { adapter, calls } = fakeGoogle([{ start: '2026-12-15T14:00:00.000Z', end: '2026-12-15T14:30:00.000Z' }]);
    const moved = await adapter.reschedule!(
      {
        bookingId: 'evt-1',
        slot: { eventTypeId: 'google-secondary-30m', start: '2026-12-15T14:15:00.000Z' },
        timeZone: 'Europe/Prague',
      },
      signal(),
    );
    const patch = calls.find((c) => c.method === 'PATCH')!;
    expect(patch.url.pathname.endsWith('/events/evt-1')).toBe(true);
    expect(patch.url.searchParams.get('sendUpdates')).toBe('all');
    expect(patch.body).toEqual({
      start: { dateTime: '2026-12-15T14:15:00.000Z', timeZone: 'Europe/Prague' },
      end: { dateTime: '2026-12-15T14:45:00.000Z', timeZone: 'Europe/Prague' },
    });
    expect(moved.start).toBe('2026-12-15T14:15:00.000Z');
  });

  it('refuses to move onto another busy event', async () => {
    const { adapter } = fakeGoogle([
      { start: '2026-12-15T14:00:00.000Z', end: '2026-12-15T14:30:00.000Z' },
      { start: '2026-12-15T15:00:00.000Z', end: '2026-12-15T15:30:00.000Z' },
    ]);
    await expect(
      adapter.reschedule!(
        { bookingId: 'evt-1', slot: { eventTypeId: 'google-secondary-30m', start: '2026-12-15T15:00:00.000Z' } },
        signal(),
      ),
    ).rejects.toMatchObject({ reason: 'slot_taken' });
  });
});
