// PANT-2726 — `booking.google` is chosen in `cardea settings wizard <slug> booking`: the person allows
// Cardea to manage the concierge account's calendars in the browser, a calendar of the receptionist's
// own is created there when none is named, and the receptionist then books on it with invitations and
// a Meet link, and moves and cancels with updates.
import { afterEach, describe, expect, it } from 'vitest';
import {
  BOOKING_GOOGLE_ID,
  BookingGoogleSettingsSchema,
  bookingGoogleDescriptor,
} from '../../src/adapters/booking/google/index.js';
import {
  GOOGLE_CALENDARS_CREATE_URL,
  GOOGLE_CALENDARS_URL,
  GOOGLE_CONCIERGE_SCOPE,
  GOOGLE_FREEBUSY_URL,
  GOOGLE_TOKEN_URL,
} from '../../src/adapters/calendar/google/index.js';
import type { FetchLike } from '../../src/adapters/calendar/ics-feed/index.js';
import { createBookingService, NO_EVENT_TYPE } from '../../src/booking/index.js';
import type { BookingAdapter } from '../../src/contracts/booking.js';
import { machineTimeZone } from '../../src/meetings/chat/time.js';
import { ADAPTER_ANSWERS } from '../../src/wizard/adapter-answers.js';
import { bookingDb } from '../support/booking-store.js';
import { CLIENT_ID } from '../support/fake-google-calendar.js';
import { calendarRig, SLUG } from './calendar-support.js';
import { ADDRESS } from './google-support.js';
import { secretsEnv, snapshot } from './setup-support.js';

const BOOKING_WIZARD = ['settings', 'wizard', SLUG, 'booking'];
const CLIENT_SECRET = 'example-client-secret';
const REFRESH = 'example-concierge-refresh-token';
const CREATED = 'cardea-studio-0001@group.calendar.example.com';
const field = (name: string) => `${BOOKING_GOOGLE_ID}.${name}`;

interface Call {
  method: string;
  url: URL;
  body: unknown;
}

const json = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

/** Google as the concierge account sees it: the token endpoint, calendars, free/busy and events. */
function fakeConcierge(scope = GOOGLE_CONCIERGE_SCOPE) {
  const calls: Call[] = [];
  const events = new Map<string, { start: { dateTime: string }; end: { dateTime: string } }>();
  let made = 0;
  const fetchImpl: FetchLike = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const raw = typeof init?.body === 'string' ? init.body : undefined;
    if (String(input) === GOOGLE_TOKEN_URL) {
      const form = new URLSearchParams(raw);
      calls.push({ method, url, body: form.get('grant_type') });
      if (form.get('client_secret') !== CLIENT_SECRET) return json({ error: 'invalid_client' }, 401);
      const code = form.get('grant_type') === 'authorization_code';
      if (!code && form.get('refresh_token') !== REFRESH) return json({ error: 'invalid_grant' }, 400);
      return json({ access_token: 'access', expires_in: 3599, scope, ...(code ? { refresh_token: REFRESH } : {}) });
    }
    const body = raw === undefined ? undefined : JSON.parse(raw);
    calls.push({ method, url, body });
    if (String(input) === GOOGLE_CALENDARS_CREATE_URL) return json({ id: CREATED, summary: body.summary });
    if (String(input) === GOOGLE_FREEBUSY_URL) return json({ calendars: { [CREATED]: { busy: [] } } });
    if (!String(input).startsWith(`${GOOGLE_CALENDARS_URL}${encodeURIComponent(CREATED)}/events`)) {
      return json({ error: { code: 404 } }, 404);
    }
    const id = url.pathname.split('/events/')[1];
    if (method === 'DELETE') {
      events.delete(id ?? '');
      return new Response(null, { status: 204 });
    }
    if (method === 'POST') {
      made += 1;
      const event = { start: body.start, end: body.end };
      events.set(`evt-${made}`, event);
      return json({
        id: `evt-${made}`,
        status: 'confirmed',
        ...event,
        hangoutLink: 'https://meet.google.com/abc-defg-hij',
      });
    }
    const event = events.get(id ?? '');
    if (event === undefined) return json({ error: { code: 404 } }, 404);
    if (method === 'PATCH') {
      event.start = body.start;
      event.end = body.end;
    }
    return json({ id, status: 'confirmed', ...event, hangoutLink: 'https://meet.google.com/abc-defg-hij' });
  };
  return { calls, events, fetchImpl };
}

/** The browser: says yes to the address the wizard shows. */
async function sayYes(address: string): Promise<Response> {
  const asked = new URL(address).searchParams;
  const back = new URL(asked.get('redirect_uri') ?? '');
  back.search = new URLSearchParams({ state: asked.get('state') ?? '', code: 'example-code' }).toString();
  return fetch(back);
}

async function rigWith(google: ReturnType<typeof fakeConcierge>) {
  const rig = await calendarRig([bookingGoogleDescriptor({ fetchImpl: google.fetchImpl, waitMs: 5_000 })]);
  const setUp = async (replies: Record<string, string>, browser: (address: string) => Promise<unknown> = sayYes) => {
    const shown: string[] = [];
    const done: Promise<unknown>[] = [];
    const run = await rig.atTerminal(
      BOOKING_WIZARD,
      {
        'adapters.booking': BOOKING_GOOGLE_ID,
        [field('clientId')]: CLIENT_ID,
        [field('CLIENT_SECRET')]: CLIENT_SECRET,
        ...replies,
      },
      true,
      (lines) => {
        shown.push(...lines);
        const address = lines.find((line) => ADDRESS.test(line));
        if (address !== undefined) done.push(browser(address));
      },
    );
    await Promise.all(done);
    return { ...run, shown, address: shown.find((line) => ADDRESS.test(line)) };
  };
  return { rig, setUp };
}

describe('PANT-2726 booking.google in the wizard', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (closers.length > 0) await closers.pop()?.();
  });

  it('is offered for booking, asks to manage calendars and creates the receptionist its own calendar', async () => {
    const google = fakeConcierge();
    const { rig, setUp } = await rigWith(google);
    closers.push(() => rig.close());

    const run = await setUp({});
    expect(run.err).toBe('');
    expect(run.code).toBe(0);
    const asked = new URL(run.address ?? '').searchParams;
    expect(asked.get('scope')).toBe(GOOGLE_CONCIERGE_SCOPE);
    expect(asked.get('client_id')).toBe(CLIENT_ID);

    // A secondary calendar named for the receptionist; its id is what is stored.
    const create = google.calls.find((c) => c.url.href === GOOGLE_CALENDARS_CREATE_URL);
    expect(create?.body).toEqual({ summary: `Cardea (${SLUG})` });
    const settings = await rig.setup.settings(SLUG);
    expect(JSON.stringify(settings)).toContain(CREATED);
    expect(JSON.stringify(settings)).not.toContain(REFRESH);
    expect(secretsEnv(rig.setup.home)).toContain(REFRESH);
    expect(secretsEnv(rig.setup.home)).toContain(CLIENT_SECRET);
  });

  it('books through the wizard-configured calendar: invitation with Meet, then a move and a cancel with updates', async () => {
    const google = fakeConcierge();
    const { rig, setUp } = await rigWith(google);
    closers.push(() => rig.close());
    expect((await setUp({ [field('calendar')]: CREATED, [field('slotMinutes')]: '45' })).code).toBe(0);
    // A named calendar is used as it is: nothing is created.
    expect(google.calls.some((c) => c.url.href === GOOGLE_CALENDARS_CREATE_URL)).toBe(false);

    const runtime = rig.setup.mechanism.open(rig.setup.home);
    closers.push(() => runtime.close());
    const opened = await runtime.resolver.get(SLUG, 'booking');
    if (!opened.ok) throw new Error(opened.reason);
    const adapter = opened.instance as BookingAdapter;
    const [eventType] = await adapter.eventTypes(AbortSignal.timeout(5_000));
    expect(eventType?.lengthMinutes).toBe(45);

    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    const service = createBookingService(store, adapter, {
      time_zone: 'UTC',
      meet_link: true,
      // Before the meeting: a request whose time has passed expires (PANT-3416).
      now: () => Date.parse('2026-12-01T09:00:00.000Z'),
    });
    const held = await service.create({
      title: 'Planning',
      start: '2026-12-15T10:00:00.000Z',
      eventTypeId: eventType?.id ?? '',
      attendees: [
        { name: 'Alex Example', email: 'alex@example.com' },
        { name: 'Sam Example', email: 'sam@example.com' },
      ],
    });
    if (!held.ok) throw new Error(held.reason);
    expect(google.events.size).toBe(0);

    const approved = await service.approve(held.booking.id);
    if (!approved.ok) throw new Error(approved.reason);
    expect(approved.booking.meetingUrl).toBe('https://meet.google.com/abc-defg-hij');
    const insert = google.calls.find((c) => c.method === 'POST' && c.url.pathname.endsWith('/events'));
    expect(insert?.url.searchParams.get('sendUpdates')).toBe('all');
    expect(insert?.url.searchParams.get('conferenceDataVersion')).toBe('1');
    expect(insert?.body).toMatchObject({
      summary: 'Planning',
      end: { dateTime: '2026-12-15T10:45:00.000Z' },
      attendees: [{ email: 'alex@example.com' }, { email: 'sam@example.com' }],
      conferenceData: { createRequest: { conferenceSolutionKey: { type: 'hangoutsMeet' } } },
    });

    const moved = await service.reschedule(held.booking.id, { start: '2026-12-16T10:00:00.000Z' });
    expect(moved.ok).toBe(true);
    const patch = google.calls.find((c) => c.method === 'PATCH');
    expect(patch?.url.searchParams.get('sendUpdates')).toBe('all');

    expect((await service.cancel(held.booking.id)).ok).toBe(true);
    const removed = google.calls.find((c) => c.method === 'DELETE');
    expect(removed?.url.searchParams.get('sendUpdates')).toBe('all');
    expect(google.events.size).toBe(0);
  });

  it('a permission narrower than managing calendars, or nobody in the browser, changes nothing', async () => {
    const google = fakeConcierge('https://www.googleapis.com/auth/calendar.events.readonly');
    const { rig, setUp } = await rigWith(google);
    closers.push(() => rig.close());
    const before = snapshot(rig.setup.home);
    const less = await setUp({});
    expect(less.code).toBe(1);
    expect(less.err).toMatch(/Cardea may not book on Google Calendar/);
    expect(google.calls.some((c) => c.url.href === GOOGLE_CALENDARS_CREATE_URL)).toBe(false);
    expect(snapshot(rig.setup.home)).toEqual(before);
  });

  it('refuses primary, and a script must name the calendar', () => {
    expect(BookingGoogleSettingsSchema.safeParse({ clientId: CLIENT_ID, calendar: 'primary' }).success).toBe(false);
    expect(BookingGoogleSettingsSchema.safeParse({ clientId: CLIENT_ID, calendar: CREATED }).success).toBe(true);
    const translate = ADAPTER_ANSWERS[BOOKING_GOOGLE_ID];
    expect(translate?.({ clientId: CLIENT_ID, calendar: '' }).ok).toBe(false);
    expect(translate?.({ clientId: CLIENT_ID, calendar: CREATED, slotMinutes: '2' }).ok).toBe(false);
    expect(translate?.({ clientId: CLIENT_ID, calendar: CREATED, slotMinutes: '' })).toEqual({
      ok: true,
      settings: { clientId: CLIENT_ID, calendar: CREATED },
    });
  });
});

// PANT-3418 — Given Google booking with its one meeting type and no type chosen, Then that type is used
// and doctor probes it; Given no type at all, Then doctor fails with the fix. The time zone given in setup,
// or this machine's, is saved and shown in the review.
describe('PANT-3418 booking.google: meeting type and time zone', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (closers.length > 0) await closers.pop()?.();
  });

  const bookingFindings = async (rig: Awaited<ReturnType<typeof rigWith>>['rig']) =>
    (await rig.setup.mechanism.doctor(rig.setup.home)).filter((f) => f.adapter === BOOKING_GOOGLE_ID);

  it('saves the machine time zone and no meeting type, shows the zone, and doctor probes the one type', async () => {
    const google = fakeConcierge();
    const { rig, setUp } = await rigWith(google);
    closers.push(() => rig.close());
    const run = await setUp({});
    expect(run.code).toBe(0);
    const { booking } = (await rig.setup.settings(SLUG)) as { booking?: Record<string, unknown> };
    expect(booking).toMatchObject({ mode: 'hold', time_zone: machineTimeZone() });
    expect(booking?.event_type).toBeUndefined();
    expect(run.shown.some((line) => line.includes('Time zone') && line.includes(machineTimeZone()))).toBe(true);

    const before = google.calls.filter((c) => c.url.href === GOOGLE_FREEBUSY_URL).length;
    const findings = await bookingFindings(rig);
    expect(findings.filter((f) => f.level === 'fail')).toEqual([]);
    expect(findings.map((f) => f.message).join('\n')).not.toContain(NO_EVENT_TYPE);
    expect(google.calls.filter((c) => c.url.href === GOOGLE_FREEBUSY_URL).length).toBeGreaterThan(before);
  });

  it('saves the time zone given in setup', async () => {
    const { rig, setUp } = await rigWith(fakeConcierge());
    closers.push(() => rig.close());
    expect((await setUp({ 'booking.time_zone': 'Europe/Paris' })).code).toBe(0);
    const { booking } = (await rig.setup.settings(SLUG)) as { booking?: Record<string, unknown> };
    expect(booking?.time_zone).toBe('Europe/Paris');
  });

  it('doctor fails with the fix when no meeting type is chosen and the adapter has none of its own', async () => {
    const google = fakeConcierge();
    const descriptor = bookingGoogleDescriptor({ fetchImpl: google.fetchImpl, waitMs: 5_000 });
    const noDefault = {
      ...descriptor,
      async create(...args: Parameters<typeof descriptor.create>) {
        const adapter = (await descriptor.create(...args)) as BookingAdapter;
        const { defaultEventType: _none, ...rest } = adapter;
        return rest;
      },
    } as typeof descriptor;
    const rig = await calendarRig([noDefault]);
    closers.push(() => rig.close());
    const run = await rig.atTerminal(
      BOOKING_WIZARD,
      {
        'adapters.booking': BOOKING_GOOGLE_ID,
        [field('clientId')]: CLIENT_ID,
        [field('CLIENT_SECRET')]: CLIENT_SECRET,
      },
      true,
      (lines) => {
        const address = lines.find((line) => ADDRESS.test(line));
        if (address !== undefined) void sayYes(address);
      },
    );
    expect(run.code).toBe(0);
    const findings = await bookingFindings(rig);
    expect(findings).toContainEqual(
      expect.objectContaining({
        level: 'fail',
        message: expect.stringContaining(NO_EVENT_TYPE),
        fix: expect.stringContaining(`cardea settings set ${SLUG} booking.event_type`),
      }),
    );
  });
});
