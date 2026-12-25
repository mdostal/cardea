import { Secret } from '@cardea/conversation';
import { createGoogleSecondaryBookingAdapter, GOOGLE_TOKEN_URL } from '../../src/adapters/calendar/google/index.js';
import type { FetchLike } from '../../src/adapters/calendar/ics-feed/index.js';
import { CLIENT_ID } from './fake-google-calendar.js';

interface Call {
  method: string;
  url: URL;
  body: unknown;
}

const json = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

/**
 * A Google stand-in that records each call; `busy` is what free/busy reports and `events` what a list of
 * the calendar's events in a window returns (S21-03: what blocks a busy time).
 */
export function fakeGoogle(busy: { start: string; end: string }[] = [], events: Record<string, unknown>[] = []) {
  const event: Record<string, unknown> = {};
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
    if (method === 'GET' && url.pathname.endsWith('/events')) return json({ items: events });
    if (method === 'GET') {
      return json({
        id: 'evt-1',
        status: 'confirmed',
        start: { dateTime: '2026-12-15T14:00:00.000Z' },
        end: { dateTime: '2026-12-15T14:30:00.000Z' },
        ...event,
      });
    }
    Object.assign(event, body);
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
    calendarId: 'alpha-calendar@example.com',
    receptionistSlug: 'alpha',
    slotMinutes: 30,
  });
  return { adapter, calls, event };
}
