// In-memory fake Cal.com v2 booking server for tests (no network, CARDEA_TEST=1).
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Secret } from '@cardea/conversation';
import { createCalcomBookingAdapter } from '../../src/adapters/booking/calcom/index.js';
import type { BookingAdapter } from '../../src/contracts/booking.js';

export interface FakeCalcomBookingState {
  eventTypes: Array<{ id: number; slug: string; title: string; lengthInMinutes: number }>;
  slots: Set<string>;
  bookings: Map<
    string,
    {
      uid: string;
      eventTypeId: string;
      start: string;
      attendee: { name: string; email?: string; phoneNumber?: string; timeZone: string };
      note?: string;
      cancelled?: boolean;
    }
  >;
  links: Array<{ eventTypeId: string; bookingUrl: string; expiresAt?: string }>;
  requests: Array<{ method: string; path: string; version?: string; body?: unknown }>;
}

export interface FakeCalcomBookingServer {
  url: string;
  apiKey: string;
  state: FakeCalcomBookingState;
  takeSlot(start: string): void;
  close(): Promise<void>;
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw.length > 0 ? JSON.parse(raw) : undefined;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function fakeCalcomBooking(
  initialSlots: readonly string[] = [
    '2026-12-15T10:00:00.000Z',
    '2026-12-15T11:00:00.000Z',
    '2026-12-15T14:00:00.000Z',
    '2026-12-16T09:00:00.000Z',
  ],
): Promise<FakeCalcomBookingServer> {
  const apiKey = 'cal_test_fake_key_0001';
  const state: FakeCalcomBookingState = {
    eventTypes: [{ id: 101, slug: 'intro-30m', title: '30 Min Intro', lengthInMinutes: 30 }],
    slots: new Set(initialSlots.map((s) => new Date(s).toISOString())),
    bookings: new Map(),
    links: [],
    requests: [],
  };
  let nextId = 1;

  const server = createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const version = typeof req.headers['cal-api-version'] === 'string' ? req.headers['cal-api-version'] : undefined;
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${apiKey}`) {
      sendJson(res, 401, { status: 'error', error: { message: 'Unauthorized' } });
      return;
    }

    const body = method === 'POST' ? await readBody(req) : undefined;
    state.requests.push({ method, path: url.pathname, version, body });

    if (method === 'GET' && url.pathname === '/v2/event-types') {
      sendJson(res, 200, { status: 'success', data: state.eventTypes });
      return;
    }

    if (method === 'GET' && url.pathname === '/v2/slots') {
      const startParam = url.searchParams.get('start');
      const endParam = url.searchParams.get('end');
      const fromMs = startParam ? new Date(startParam).getTime() : -Infinity;
      const toMs = endParam ? new Date(endParam).getTime() : Infinity;
      const grouped: Record<string, Array<{ start: string }>> = {};
      for (const slot of state.slots) {
        const ms = new Date(slot).getTime();
        if (ms < fromMs || ms > toMs) continue;
        const day = slot.slice(0, 10);
        grouped[day] ??= [];
        grouped[day]!.push({ start: slot });
      }
      sendJson(res, 200, { status: 'success', data: grouped });
      return;
    }

    if (method === 'POST' && url.pathname === '/v2/bookings') {
      const payload = body as {
        start: string;
        eventTypeId: string | number;
        attendee: { name: string; email?: string; phoneNumber?: string; timeZone: string };
        bookingFieldsResponses?: { notes?: string };
      };
      const iso = new Date(payload.start).toISOString();
      if (!state.slots.has(iso)) {
        // Simulates Cal.com returning 400 when a slot is no longer available.
        sendJson(res, 400, { status: 'error', error: { message: 'No available users found' } });
        return;
      }
      state.slots.delete(iso);
      const uid = `cal_bk_${nextId++}`;
      state.bookings.set(uid, {
        uid,
        eventTypeId: String(payload.eventTypeId),
        start: iso,
        attendee: payload.attendee,
        note: payload.bookingFieldsResponses?.notes,
      });
      sendJson(res, 201, {
        status: 'success',
        data: {
          uid,
          start: iso,
          end: new Date(new Date(iso).getTime() + 30 * 60_000).toISOString(),
          status: 'accepted',
        },
      });
      return;
    }

    const linkMatch = /^\/v2\/event-types\/([^/]+)\/private-links$/.exec(url.pathname);
    if (method === 'POST' && linkMatch) {
      const eventTypeId = decodeURIComponent(linkMatch[1]!);
      const payload = (body ?? {}) as { expiresAt?: string };
      const bookingUrl = `https://cal.example.com/d/private-${nextId++}/intro-30m`;
      const expiresAt = payload.expiresAt ?? new Date(Date.now() + 86_400_000).toISOString();
      state.links.push({ eventTypeId, bookingUrl, expiresAt });
      sendJson(res, 201, { status: 'success', data: { bookingUrl, expiresAt } });
      return;
    }

    const rescheduleMatch = /^\/v2\/bookings\/([^/]+)\/reschedule$/.exec(url.pathname);
    if (method === 'POST' && rescheduleMatch) {
      // Cal.com makes a new booking with a new uid and cancels the old one (PANT-2718).
      const old = state.bookings.get(decodeURIComponent(rescheduleMatch[1]!));
      if (!old || old.cancelled) {
        sendJson(res, 404, { status: 'error', error: { message: 'Booking not found' } });
        return;
      }
      const iso = new Date((body as { start: string }).start).toISOString();
      if (!state.slots.has(iso)) {
        sendJson(res, 409, { status: 'error', error: { message: 'Slot taken' } });
        return;
      }
      state.slots.delete(iso);
      old.cancelled = true;
      state.slots.add(old.start);
      const uid = `cal_bk_${nextId++}`;
      state.bookings.set(uid, { ...old, uid, start: iso, cancelled: false });
      sendJson(res, 201, {
        status: 'success',
        data: {
          uid,
          start: iso,
          end: new Date(new Date(iso).getTime() + 30 * 60_000).toISOString(),
          status: 'accepted',
          location: 'https://meet.example.com/room-1',
        },
      });
      return;
    }

    const cancelMatch = /^\/v2\/bookings\/([^/]+)\/cancel$/.exec(url.pathname);
    if (method === 'POST' && cancelMatch) {
      const uid = decodeURIComponent(cancelMatch[1]!);
      const existing = state.bookings.get(uid);
      if (!existing) {
        sendJson(res, 404, { status: 'error', error: { message: 'Booking not found' } });
        return;
      }
      existing.cancelled = true;
      state.slots.add(existing.start);
      sendJson(res, 200, { status: 'success', data: { uid, status: 'cancelled' } });
      return;
    }

    sendJson(res, 404, { status: 'error', error: { message: 'Not found' } });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  // Use https-like baseUrl? Wait: parseBookingCalcomBaseUrl requires https:// even with allowPrivate,
  // so we inject a fetchImpl that maps https://127.0.0.1:<port> to http://127.0.0.1:<port>.
  const url = `https://127.0.0.1:${port}`;

  return {
    url,
    apiKey,
    state,
    takeSlot(start: string) {
      state.slots.delete(new Date(start).toISOString());
    },
    close() {
      return new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}

export function calcomBookingAdapter(server: FakeCalcomBookingServer): BookingAdapter {
  const fetchImpl: typeof fetch = (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const mapped = raw.replace(/^https:\/\/127\.0\.0\.1:/, 'http://127.0.0.1:');
    return fetch(mapped, init);
  };
  return createCalcomBookingAdapter({
    settings: { baseUrl: server.url, allowPrivate: true },
    apiKey: async () => Secret.of(server.apiKey),
    fetchImpl,
  });
}
