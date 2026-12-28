// In-memory fake Calendly v2 booking server for tests (no network, CARDEA_TEST=1).
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Secret } from '@cardea/conversation';
import {
  type CalendlyBookingAdapter,
  type CalendlyRawEventType,
  createCalendlyBookingAdapter,
} from '../../src/adapters/booking/calendly/index.js';

export interface FakeCalendlyBookingState {
  userUri: string;
  eventTypes: CalendlyRawEventType[];
  slots: Set<string>;
  bookings: Map<
    string,
    {
      eventUuid: string;
      eventUri: string;
      inviteeUri: string;
      eventType: string;
      startTime: string;
      invitee: { email: string; name: string; timezone: string };
      cancelled?: boolean;
    }
  >;
  links: Array<{ owner: string; bookingUrl: string; maxEventCount: number }>;
  requests: Array<{ method: string; path: string; search: string; body?: unknown }>;
}

export interface FakeCalendlyBookingServer {
  url: string;
  token: string;
  state: FakeCalendlyBookingState;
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

export async function fakeCalendlyBooking(
  initialSlots: readonly string[] = [
    '2026-12-15T10:00:00.000Z',
    '2026-12-15T11:00:00.000Z',
    '2026-12-15T14:00:00.000Z',
    '2026-12-16T09:00:00.000Z',
  ],
): Promise<FakeCalendlyBookingServer> {
  const token = 'calendly_test_fake_pat_0001';
  let nextId = 1;

  const state: FakeCalendlyBookingState = {
    userUri: '',
    eventTypes: [],
    slots: new Set(initialSlots.map((s) => new Date(s).toISOString())),
    bookings: new Map(),
    links: [],
    requests: [],
  };

  const server = createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${token}`) {
      sendJson(res, 401, { title: 'Unauthenticated', message: 'Invalid token' });
      return;
    }

    const body = method === 'POST' ? await readBody(req) : undefined;
    state.requests.push({ method, path: url.pathname, search: url.search, body });

    if (method === 'GET' && url.pathname === '/users/me') {
      sendJson(res, 200, { resource: { uri: state.userUri } });
      return;
    }

    if (method === 'GET' && url.pathname === '/event_types') {
      sendJson(res, 200, { collection: state.eventTypes });
      return;
    }

    if (method === 'GET' && url.pathname === '/event_type_available_times') {
      const startParam = url.searchParams.get('start_time');
      const endParam = url.searchParams.get('end_time');
      const fromMs = startParam ? new Date(startParam).getTime() : -Infinity;
      const toMs = endParam ? new Date(endParam).getTime() : Infinity;
      const collection: Array<{ start_time: string; status: string }> = [];
      for (const slot of state.slots) {
        const ms = new Date(slot).getTime();
        if (ms < fromMs || ms > toMs) continue;
        collection.push({ start_time: slot, status: 'available' });
      }
      sendJson(res, 200, { collection });
      return;
    }

    if (method === 'POST' && url.pathname === '/invitees') {
      const payload = body as {
        event_type: string;
        start_time: string;
        invitee: { email?: string; name: string; timezone: string };
      };
      if (!payload.invitee?.email) {
        sendJson(res, 400, { title: 'Invalid Argument', message: 'invitee.email is required' });
        return;
      }
      const iso = new Date(payload.start_time).toISOString();
      if (!state.slots.has(iso)) {
        sendJson(res, 400, { title: 'Invalid Argument', message: 'Selected time is not available' });
        return;
      }
      state.slots.delete(iso);
      const idNum = nextId++;
      const eventUuid = `evt_${idNum}`;
      const eventUri = `${baseUrl}/scheduled_events/${eventUuid}`;
      const inviteeUri = `${eventUri}/invitees/inv_${idNum}`;
      state.bookings.set(eventUuid, {
        eventUuid,
        eventUri,
        inviteeUri,
        eventType: payload.event_type,
        startTime: iso,
        invitee: {
          email: payload.invitee.email,
          name: payload.invitee.name,
          timezone: payload.invitee.timezone,
        },
      });
      sendJson(res, 201, {
        resource: {
          uri: inviteeUri,
          event: eventUri,
          start_time: iso,
          end_time: new Date(new Date(iso).getTime() + 30 * 60_000).toISOString(),
          status: 'active',
        },
      });
      return;
    }

    if (method === 'POST' && url.pathname === '/scheduling_links') {
      const payload = body as { max_event_count: number; owner: string; owner_type: string };
      const bookingUrl = `https://calendly.example.com/d/one-use-${nextId++}/intro-30m`;
      state.links.push({
        owner: payload.owner,
        bookingUrl,
        maxEventCount: payload.max_event_count,
      });
      sendJson(res, 201, {
        resource: {
          booking_url: bookingUrl,
          owner: payload.owner,
          owner_type: payload.owner_type,
        },
      });
      return;
    }

    const cancelMatch = /^\/scheduled_events\/([^/]+)\/cancellation$/.exec(url.pathname);
    if (method === 'POST' && cancelMatch) {
      const uuid = decodeURIComponent(cancelMatch[1]!);
      const existing = state.bookings.get(uuid);
      if (!existing) {
        sendJson(res, 404, { title: 'Not Found', message: 'Event not found' });
        return;
      }
      existing.cancelled = true;
      state.slots.add(existing.startTime);
      sendJson(res, 201, { resource: { canceled_by: 'Operator' } });
      return;
    }

    sendJson(res, 404, { title: 'Not Found', message: 'Not found' });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  state.userUri = `${baseUrl}/users/user_0001`;
  state.eventTypes = [
    {
      uri: `${baseUrl}/event_types/et_intro_30m`,
      name: '30 Min Intro',
      slug: 'intro-30m',
      duration: 30,
      active: true,
    },
  ];

  return {
    url: baseUrl,
    token,
    state,
    takeSlot(start: string) {
      state.slots.delete(new Date(start).toISOString());
    },
    close() {
      return new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}

export function calendlyBookingAdapter(
  server: FakeCalendlyBookingServer,
  opts?: { plan?: 'free' | 'paid'; now?: () => number },
): CalendlyBookingAdapter {
  return createCalendlyBookingAdapter({
    baseUrl: server.url,
    settings: { ...(opts?.plan ? { plan: opts.plan } : {}) },
    token: async () => Secret.of(server.token),
    ...(opts?.now ? { now: opts.now } : {}),
  });
}
