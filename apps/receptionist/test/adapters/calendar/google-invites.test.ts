// PANT-2718 — Google booking sends real invitations: `sendUpdates=all` on insert, move and delete, a
// Meet link by default (`conferenceDataVersion=1` and a `hangoutsMeet` create request), the title and
// description from the request, and every attendee invited.
import { describe, expect, it } from 'vitest';
import { GOOGLE_SEND_UPDATES, googleEventBody } from '../../../src/adapters/calendar/google/index.js';
import { fakeGoogle } from '../../support/fake-google-booking.js';
import { bookIt, cancelIt, moveIt } from '../../support/permits.js';

const signal = () => AbortSignal.timeout(5_000);
const slot = { eventTypeId: 'google-secondary-30m', start: '2026-12-15T14:00:00.000Z' };

describe('PANT-2718 Google invitations', () => {
  it('inserts with sendUpdates=all, a Meet create request, the title, the note and every attendee', async () => {
    const { adapter, calls } = fakeGoogle();
    const booked = await bookIt(
      adapter,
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
    await bookIt(
      adapter,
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
    await cancelIt(adapter, 'evt-1', signal());
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('DELETE');
    expect(calls[0]!.url.pathname.endsWith('/events/evt-1')).toBe(true);
    expect(calls[0]!.url.searchParams.get('sendUpdates')).toBe('all');
  });

  it('moves an event with a PATCH and sendUpdates=all, ignoring its own busy time', async () => {
    // The event's own half hour is busy; the new time overlaps it and is still free to move into.
    const { adapter, calls } = fakeGoogle([{ start: '2026-12-15T14:00:00.000Z', end: '2026-12-15T14:30:00.000Z' }]);
    const moved = await moveIt(
      adapter,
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
      moveIt(
        adapter,
        { bookingId: 'evt-1', slot: { eventTypeId: 'google-secondary-30m', start: '2026-12-15T15:00:00.000Z' } },
        signal(),
      ),
    ).rejects.toMatchObject({ reason: 'slot_taken' });
  });
});
