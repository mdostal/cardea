// S10.13 — Secondary Google Calendar booking isolation per receptionist inside one shared concierge account.
import { Secret } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createGoogleSecondaryBookingAdapter,
  GOOGLE_CALENDARS_CREATE_URL,
  GOOGLE_CALENDARS_URL,
  GOOGLE_FREEBUSY_URL,
  GOOGLE_TOKEN_URL,
  provisionSecondaryCalendar,
  querySecondaryFreeBusy,
} from '../../../src/adapters/calendar/google/index.js';
import type { FetchLike } from '../../../src/adapters/calendar/ics-feed/index.js';
import { BookingError } from '../../../src/contracts/booking.js';
import { startFakeCalendarServer } from '../../support/fake-calendar.js';
import { CLIENT_ID } from '../../support/fake-google-calendar.js';
import { bookIt } from '../../support/permits.js';

interface StoredEvent {
  id: string;
  summary: string;
  start: string;
  end: string;
}

describe('S10.13: secondary Google Calendar booking isolation', () => {
  const closers: (() => Promise<void>)[] = [];

  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });

  it('writes alpha bookings to alpha secondary calendar and blocks only alpha availability, leaving beta unaffected', async () => {
    const server = await startFakeCalendarServer();
    closers.push(() => server.close());

    const calendars = new Map<string, { id: string; summary: string; events: StoredEvent[] }>();
    let calSeq = 0;
    let evtSeq = 0;

    server.setBehavior({
      answer({ method, path, body, authorization }) {
        const url = new URL(path, 'http://127.0.0.1');
        if (method === 'POST' && url.pathname === '/token') {
          return {
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ access_token: 'concierge-access-token', expires_in: 3599 }),
          };
        }
        if (authorization !== 'Bearer concierge-access-token') {
          return { status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'unauthorized' }) };
        }
        if (method === 'POST' && url.pathname === '/calendar/v3/calendars') {
          calSeq += 1;
          const req = JSON.parse(body) as { summary?: string };
          const id = `secondary-${calSeq}@group.calendar.google.com`;
          const summary = req.summary ?? `Calendar ${calSeq}`;
          calendars.set(id, { id, summary, events: [] });
          return { status: 200, contentType: 'application/json', body: JSON.stringify({ id, summary }) };
        }
        if (method === 'POST' && url.pathname === '/calendar/v3/freeBusy') {
          const req = JSON.parse(body) as { timeMin: string; timeMax: string; items: { id: string }[] };
          const minMs = Date.parse(req.timeMin);
          const maxMs = Date.parse(req.timeMax);
          const result: Record<string, { busy: { start: string; end: string }[] }> = {};
          for (const item of req.items) {
            const cal = calendars.get(item.id);
            const busy = (cal?.events ?? [])
              .filter((e) => Date.parse(e.start) < maxMs && Date.parse(e.end) > minMs)
              .map((e) => ({ start: e.start, end: e.end }));
            result[item.id] = { busy };
          }
          return { status: 200, contentType: 'application/json', body: JSON.stringify({ calendars: result }) };
        }
        const eventsMatch = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(url.pathname);
        if (method === 'POST' && eventsMatch !== null) {
          const calId = decodeURIComponent(eventsMatch[1] as string);
          const cal = calendars.get(calId);
          if (cal === undefined) {
            return { status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'not found' }) };
          }
          evtSeq += 1;
          const req = JSON.parse(body) as {
            summary: string;
            start: { dateTime: string };
            end: { dateTime: string };
          };
          const created: StoredEvent = {
            id: `evt-${evtSeq}`,
            summary: req.summary,
            start: req.start.dateTime,
            end: req.end.dateTime,
          };
          cal.events.push(created);
          return {
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              id: created.id,
              status: 'confirmed',
              start: { dateTime: created.start },
              end: { dateTime: created.end },
            }),
          };
        }
        return { status: 404, contentType: 'application/json', body: JSON.stringify({ error: `unknown ${path}` }) };
      },
    });

    const fetchImpl: FetchLike = (input, init) => {
      const url = String(input);
      if (
        url !== GOOGLE_TOKEN_URL &&
        url !== GOOGLE_CALENDARS_CREATE_URL &&
        url !== GOOGLE_FREEBUSY_URL &&
        !url.startsWith(GOOGLE_CALENDARS_URL)
      ) {
        throw new Error(`unexpected URL: ${url}`);
      }
      const { pathname, search } = new URL(url);
      return server.fetchImpl(new URL(pathname + search, server.url), init);
    };

    const sharedAuth = {
      clientId: CLIENT_ID,
      clientSecret: async () => Secret.of('concierge-client-secret'),
      refreshToken: async () => Secret.of('concierge-refresh-token'),
      fetchImpl,
    };

    const signal = AbortSignal.timeout(5_000);
    const alphaCal = await provisionSecondaryCalendar(sharedAuth, { receptionistSlug: 'alpha', signal });
    const betaCal = await provisionSecondaryCalendar(sharedAuth, { receptionistSlug: 'beta', signal });
    expect(alphaCal.id).not.toBe(betaCal.id);

    const alphaBooking = createGoogleSecondaryBookingAdapter({
      ...sharedAuth,
      calendarId: alphaCal.id,
      receptionistSlug: 'alpha',
      slotMinutes: 30,
    });
    const betaBooking = createGoogleSecondaryBookingAdapter({
      ...sharedAuth,
      calendarId: betaCal.id,
      receptionistSlug: 'beta',
      slotMinutes: 30,
    });

    const windowFrom = '2026-12-15T14:00:00.000Z';
    const windowTo = '2026-12-15T15:00:00.000Z';
    const slotStart = '2026-12-15T14:00:00.000Z';
    const slotEnd = '2026-12-15T14:30:00.000Z';

    const booked = await bookIt(
      alphaBooking,
      {
        slot: { eventTypeId: 'google-secondary-30m', start: slotStart, end: slotEnd },
        attendee: { name: 'Visitor One', email: 'visitor@example.com', timeZone: 'UTC' },
      },
      signal,
    );
    expect(booked.status).toBe('confirmed');

    // Booking appears ONLY on alpha's secondary calendar.
    expect(calendars.get(alphaCal.id)?.events).toHaveLength(1);
    expect(calendars.get(betaCal.id)?.events).toHaveLength(0);

    // Free/busy blocks ONLY alpha, leaving beta completely free.
    const alphaBusy = await querySecondaryFreeBusy(sharedAuth, {
      calendarId: alphaCal.id,
      from: windowFrom,
      to: windowTo,
      signal,
    });
    const betaBusy = await querySecondaryFreeBusy(sharedAuth, {
      calendarId: betaCal.id,
      from: windowFrom,
      to: windowTo,
      signal,
    });
    expect(alphaBusy).toEqual([{ start: slotStart, end: slotEnd }]);
    expect(betaBusy).toEqual([]);

    // Alpha's 14:00 slot is no longer offered; beta still has both 14:00 and 14:30.
    const alphaSlots = await alphaBooking.slots(
      { eventTypeId: 'google-secondary-30m', from: windowFrom, to: windowTo },
      signal,
    );
    const betaSlots = await betaBooking.slots(
      { eventTypeId: 'google-secondary-30m', from: windowFrom, to: windowTo },
      signal,
    );
    expect(alphaSlots.map((s) => s.start)).toEqual(['2026-12-15T14:30:00.000Z']);
    expect(betaSlots.map((s) => s.start)).toEqual(['2026-12-15T14:00:00.000Z', '2026-12-15T14:30:00.000Z']);

    // Double-booking alpha's occupied slot fails with slot_taken.
    await expect(
      bookIt(
        alphaBooking,
        {
          slot: { eventTypeId: 'google-secondary-30m', start: slotStart, end: slotEnd },
          attendee: { name: 'Visitor Two', timeZone: 'UTC' },
        },
        signal,
      ),
    ).rejects.toThrow(BookingError);
  });
});
