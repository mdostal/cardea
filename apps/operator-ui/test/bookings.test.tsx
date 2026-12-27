// D4.22 — Given a request without an address, When the operator approves it in the UI,
// Then they are asked for one and it is booked once. Also checks refuse, cancel, the `booking`
// state notice, and that caller text is rendered as text, never HTML.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Route } from 'wouter';
import { createOperationsClient } from '../src/api/client';
import type { BookingRow, Untrusted } from '../src/api/operations';
import { createMemorySession } from '../src/api/session';
import { HeldBookings } from '../src/inbox/HeldBookings';
import { hasStarted, videoHref } from '../src/meetings/BookingsSection';
import { MeetingsBadge } from '../src/meetings/held';
import { TodayMeetings } from '../src/meetings/TodayMeetings';
import { CALENDAR_PATH, Calendar } from '../src/screens/Calendar';
import { fakeServices } from './support/render';
import { renderScreen } from './support/screens';

interface FakeBooking {
  row: BookingRow;
  name: string;
  email?: string;
  note?: string;
  brief?: string;
  title?: string;
  guests?: Array<{ name: string; email: string }>;
}

function bookingRow(id: string, state: BookingRow['state'] = 'requested'): BookingRow {
  return {
    id,
    event_type_id: '101',
    // A future slot, so a booked meeting can still be cancelled (PANT-3434).
    slot_start: '2099-12-18T14:00:00.000Z',
    slot_end: '2099-12-18T14:30:00.000Z',
    state,
    provider_booking_id: state === 'booked' ? 'prov-1' : null,
    attendee_time_zone: 'UTC',
    created_at: '2026-12-15T10:00:00.000Z',
    updated_at: '2026-12-15T10:00:00.000Z',
  };
}

function fakeBookingServer(initial: FakeBooking[], cannotBook: string | null = null) {
  const bookings = initial.map((b) => ({ ...b, row: { ...b.row } }));
  const calls: Array<{ op: string; input: Record<string, unknown> }> = [];
  const outside = (text: string) => ({ text, source: 'party' as const, truncated: false });

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const op = url.split('/api/v1/operations/')[1] ?? '';
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ op, input: body });

    if (op === 'meetings.list') {
      return json(200, { ok: true, data: { meetings: [] }, untrusted: {} });
    }
    if (op === 'booking.list') {
      const untrusted: Untrusted = {};
      bookings.forEach((b, i) => {
        untrusted[`bookings[${i}].attendee_name`] = outside(b.name);
        if (b.email) untrusted[`bookings[${i}].attendee_email`] = outside(b.email);
        if (b.note) untrusted[`bookings[${i}].note`] = outside(b.note);
        if (b.brief) untrusted[`bookings[${i}].brief`] = outside(b.brief);
        if (b.title) untrusted[`bookings[${i}].title`] = outside(b.title);
        b.guests?.forEach((g, j) => {
          untrusted[`bookings[${i}].guests[${j}].name`] = outside(g.name);
          untrusted[`bookings[${i}].guests[${j}].email`] = outside(g.email);
        });
      });
      return json(200, {
        ok: true,
        data: { bookings: bookings.map((b) => b.row), cannot_book: cannotBook },
        untrusted,
      });
    }
    if (op === 'booking.create') {
      const attendees = body.attendees as Array<{ name: string; email: string }>;
      const [main, ...guests] = attendees;
      const row: BookingRow = {
        ...bookingRow(`bk-new-${bookings.length}`),
        slot_start: String(body.start),
        guests: guests.map(() => ({})),
        meeting_link: typeof body.meeting_link === 'boolean' ? body.meeting_link : null,
        meeting_url: null,
        origin: 'operator',
        invites_go_out: true,
      };
      bookings.push({ row, name: main?.name ?? '', email: main?.email, title: String(body.title), guests });
      return json(200, { ok: true, data: { booking: row }, untrusted: {} });
    }
    if (op === 'booking.approve') {
      const target = bookings.find((b) => b.row.id === body.id);
      if (!target) return json(404, { ok: false, error: { code: 'not_found', message: 'Not found' } });
      if (typeof body.email === 'string') target.email = body.email;
      target.row = { ...target.row, state: 'booked', provider_booking_id: 'prov-booked-1' };
      return json(200, { ok: true, data: { booking: target.row }, untrusted: {} });
    }
    if (op === 'booking.refuse') {
      const target = bookings.find((b) => b.row.id === body.id);
      if (!target) return json(404, { ok: false, error: { code: 'not_found', message: 'Not found' } });
      target.row = { ...target.row, state: 'refused' };
      return json(200, { ok: true, data: { booking: target.row }, untrusted: {} });
    }
    if (op === 'booking.cancel') {
      const target = bookings.find((b) => b.row.id === body.id);
      if (!target) return json(404, { ok: false, error: { code: 'not_found', message: 'Not found' } });
      target.row = { ...target.row, state: 'cancelled' };
      return json(200, { ok: true, data: { booking: target.row }, untrusted: {} });
    }
    return json(404, { ok: false, error: { code: 'not_found', message: `unknown ${op}` } });
  };

  const client = createOperationsClient({
    session: createMemorySession('tok-test'),
    fetch: fetchImpl,
  });

  return { client, calls };
}

/** What a screen reader adds to a button from the text it points to. */
const describedBy = (button: HTMLElement) =>
  (button.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');

describe('D4.22 booking requests in the operator UI', () => {
  it('asks for an email address when approving a request without one and books it once', async () => {
    const server = fakeBookingServer([
      { row: bookingRow('bk-1', 'requested'), name: 'Alex Example', note: 'Website redesign' },
    ]);
    const services = fakeServices({ client: server.client });
    renderScreen(<Calendar />, { services, path: CALENDAR_PATH });

    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-booking="bk-1"]');
      if (!el) throw new Error('waiting for booking card');
      return el;
    });

    expect(card.id).toBe('front-desk/bk-1');
    // The heading counts only what waits for a yes (PANT-3419).
    expect(document.getElementById('bookings-heading')?.textContent).toBe('Bookings 1 waiting for your yes');
    // Clicking Approve without an email asks for an address instead of calling booking.approve yet.
    fireEvent.click(within(card).getByRole('button', { name: 'Approve' }));
    expect(server.calls.filter((c) => c.op === 'booking.approve')).toHaveLength(0);

    // The box takes the focus; Cancel gives it back to Approve, which says who and when.
    expect(document.activeElement).toBe(within(card).getByLabelText('Email address'));
    fireEvent.click(within(card).getByRole('button', { name: 'Cancel' }));
    const approve = within(card).getByRole('button', { name: 'Approve' });
    expect(document.activeElement).toBe(approve);
    expect(describedBy(approve)).toContain('Alex Example');
    expect(describedBy(approve)).toContain(card.querySelector('time')?.textContent);
    fireEvent.click(approve);
    const emailField = within(card).getByLabelText('Email address');
    fireEvent.change(emailField, { target: { value: 'alex@example.com' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Confirm approval' }));

    await waitFor(() => {
      expect(document.querySelector<HTMLElement>('[data-booking="bk-1"]')?.dataset.state).toBe('booked');
    });

    const approvals = server.calls.filter((c) => c.op === 'booking.approve');
    expect(approvals).toHaveLength(1);
    expect(approvals[0]?.input).toEqual({ slug: 'front-desk', id: 'bk-1', email: 'alex@example.com' });
  });

  it('shows a clear line for state booking, supports refuse and cancel, and renders caller text as text', async () => {
    const server = fakeBookingServer([
      { row: bookingRow('bk-uncertain', 'booking'), name: '<img src=x onerror=alert(1)>' },
      {
        row: bookingRow('bk-booked', 'booked'),
        brief: 'https://studio.example/ builds <script>robots</script>',
        name: 'Sam Example',
        email: 'sam@example.com',
      },
    ]);
    const services = fakeServices({ client: server.client });
    renderScreen(<Calendar />, { services, path: CALENDAR_PATH });

    const uncertainCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-booking="bk-uncertain"]');
      if (!el) throw new Error('waiting for uncertain booking card');
      return el;
    });
    // A booked meeting and one being booked are not counted as waiting (PANT-3419).
    expect(document.getElementById('bookings-heading')?.textContent?.trim()).toBe('Bookings');

    // Clear line for state `booking`, and caller text rendered as text, never HTML.
    expect(uncertainCard.textContent).toContain('not known whether the provider booked it');
    expect(uncertainCard.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(uncertainCard.querySelector('img')).toBeNull();

    // Turning it down clears the uncertain booking.
    fireEvent.click(within(uncertainCard).getByRole('button', { name: 'Turn it down' }));
    await waitFor(() => {
      expect(document.querySelector<HTMLElement>('[data-booking="bk-uncertain"]')?.dataset.state).toBe('refused');
    });

    // Cancel cancels a booked appointment.
    const bookedCard = document.querySelector<HTMLElement>('[data-booking="bk-booked"]');
    expect(bookedCard?.textContent).toContain('https://studio.example/ builds <script>robots</script>');
    expect(bookedCard?.querySelector('script')).toBeNull();
    if (!bookedCard) throw new Error('missing booked card');
    // Cancel asks once and says the guest is told (PANT-3419); keeping it changes nothing.
    const cancelsBefore = server.calls.filter(({ op }) => op === 'booking.cancel').length;
    fireEvent.click(within(bookedCard).getByRole('button', { name: 'Cancel meeting' }));
    const ask = within(bookedCard).getByRole('alertdialog');
    expect(ask.textContent).toContain('The guest is told');
    // The question takes the focus on the answer that changes nothing; Escape closes it and gives the focus back.
    expect(document.activeElement).toBe(within(ask).getByRole('button', { name: 'Keep the meeting' }));
    fireEvent.keyDown(ask, { key: 'Escape' });
    expect(within(bookedCard).queryByRole('alertdialog')).toBeNull();
    const cancelButton = within(bookedCard).getByRole('button', { name: 'Cancel meeting' });
    expect(document.activeElement).toBe(cancelButton);
    expect(describedBy(cancelButton)).toContain('Sam Example');
    fireEvent.click(cancelButton);
    fireEvent.click(within(bookedCard).getByRole('button', { name: 'Keep the meeting' }));
    expect(within(bookedCard).queryByRole('alertdialog')).toBeNull();
    expect(server.calls.filter(({ op }) => op === 'booking.cancel')).toHaveLength(cancelsBefore);
    fireEvent.click(within(bookedCard).getByRole('button', { name: 'Cancel meeting' }));
    fireEvent.click(
      within(within(bookedCard).getByRole('alertdialog')).getByRole('button', { name: 'Cancel and tell the guest' }),
    );
    await waitFor(() => {
      expect(document.querySelector<HTMLElement>('[data-booking="bk-booked"]')?.dataset.state).toBe('cancelled');
    });

    expect(screen.getByText('Booking cancelled. The guest was sent a cancellation.')).toBeTruthy();
  });

  it('creates a meeting from the New meeting form and shows it held with its title, attendees and invites', async () => {
    const server = fakeBookingServer([]);
    const services = fakeServices({ client: server.client });
    renderScreen(<Calendar />, { services, path: CALENDAR_PATH });

    fireEvent.click(await screen.findByRole('button', { name: 'New meeting' }));
    const form = screen.getByRole('form', { name: 'New meeting' });
    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'Project kickoff' } });
    fireEvent.change(within(form).getByLabelText('Starts'), { target: { value: '2026-12-18T14:00' } });
    fireEvent.change(within(form).getByLabelText(/^Attendees/), {
      target: { value: 'Alex Example <alex@example.com>\nsam@example.com' },
    });
    fireEvent.change(within(form).getByLabelText('Video meeting link'), { target: { value: 'no' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Create meeting' }));

    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-booking="bk-new-0"]');
      if (!el) throw new Error('waiting for the new meeting');
      return el;
    });

    const creates = server.calls.filter((c) => c.op === 'booking.create');
    expect(creates).toHaveLength(1);
    expect(creates[0]?.input).toEqual({
      slug: 'front-desk',
      title: 'Project kickoff',
      start: new Date('2026-12-18T14:00').toISOString(),
      attendees: [
        { name: 'Alex Example', email: 'alex@example.com' },
        { name: 'sam@example.com', email: 'sam@example.com' },
      ],
      meeting_link: false,
    });
    expect(screen.getByText(/held for your approval/)).toBeTruthy();
    expect(card.dataset.state).toBe('requested');
    expect(card.textContent).toContain('Project kickoff');
    expect(card.textContent).toContain('alex@example.com');
    expect(card.textContent).toContain('sam@example.com');
    expect(card.querySelector('[data-invites="yes"]')?.textContent).toBe(
      'Created by you. Invitations go to 2 attendees without a video link when booked.',
    );
  });

  it('refuses an attendee line it cannot read without calling booking.create', async () => {
    const server = fakeBookingServer([]);
    renderScreen(<Calendar />, { services: fakeServices({ client: server.client }), path: CALENDAR_PATH });

    fireEvent.click(await screen.findByRole('button', { name: 'New meeting' }));
    const form = screen.getByRole('form', { name: 'New meeting' });
    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'Call' } });
    fireEvent.change(within(form).getByLabelText('Starts'), { target: { value: '2026-12-18T14:00' } });
    fireEvent.change(within(form).getByLabelText(/^Attendees/), { target: { value: 'just a name' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Create meeting' }));

    expect((await screen.findByRole('alert')).textContent).toContain('just a name');
    expect(server.calls.filter((c) => c.op === 'booking.create')).toHaveLength(0);
  });

  // PANT-3418 — Given a booking calendar with no meeting type, Then the screen says it cannot book yet
  // and links to the booking setting; with a type, it says nothing.
  it('says it cannot book yet, with a link to the booking setting', async () => {
    const line = 'It cannot book yet: no meeting type is chosen.';
    const server = fakeBookingServer([], line);
    renderScreen(<Calendar />, { services: fakeServices({ client: server.client }), path: CALENDAR_PATH });
    const status = await screen.findByText(line, { exact: false });
    const link = within(status).getByRole('link', { name: 'Choose the booking settings' });
    expect(link.getAttribute('href')).toBe('/settings/reconfigure/booking');
  });

  it('says nothing about booking when it can book', async () => {
    const server = fakeBookingServer([]);
    renderScreen(<Calendar />, { services: fakeServices({ client: server.client }), path: CALENDAR_PATH });
    await screen.findByRole('heading', { name: 'Bookings' });
    expect(screen.queryByText(/cannot book yet/)).toBeNull();
  });
});

// PANT-3416 — a held request is impossible to miss: a count on Home in the menu and first in the Inbox,
// with Approve and Turn it down; the result shows its time, who, the invitation and the video link.
describe('PANT-3416 held requests', () => {
  const held = () => [
    { row: bookingRow('bk-1', 'requested'), name: 'Alex Example', email: 'alex@example.com' },
    { row: bookingRow('bk-2', 'requested'), name: '<b>Sam</b>' },
    { row: bookingRow('bk-3', 'expired'), name: 'Old Request' },
  ];

  it('counts the requests waiting for a yes on Home, and nothing when none waits', async () => {
    const server = fakeBookingServer(held());
    renderScreen(<MeetingsBadge />, { services: fakeServices({ client: server.client }) });
    const badge = await screen.findByTestId('meetings-badge');
    expect(badge.textContent).toContain('2');
    expect(badge.getAttribute('title')).toBe('2 bookings wait for your yes');

    const none = fakeBookingServer([{ row: bookingRow('bk-9', 'booked'), name: 'Done' }]);
    const { container } = renderScreen(<MeetingsBadge />, { services: fakeServices({ client: none.client }) });
    await waitFor(() => expect(none.calls.some((c) => c.op === 'booking.list')).toBe(true));
    expect(container.querySelector('[data-testid="meetings-badge"]')).toBeNull();
  });

  it('shows them first in the Inbox; Approve books once, Turn it down refuses, and caller text stays text', async () => {
    const server = fakeBookingServer(held());
    renderScreen(
      <Route path="/inbox/:id?">
        <HeldBookings slug="front-desk" />
      </Route>,
      { services: fakeServices({ client: server.client }), path: '/inbox/bk-2' },
    );
    const section = await screen.findByTestId('held-bookings');
    expect(within(section).getByRole('heading', { name: /Waiting for your yes/ }).textContent).toContain('(2)');
    // The expired one is not offered for approval.
    expect(section.querySelector('[data-held="bk-3"]')).toBeNull();
    // A push opens /inbox/<id>; that card is marked.
    expect(section.querySelector('[data-held="bk-2"]')?.getAttribute('aria-current')).toBe('true');
    expect(section.querySelector('b')).toBeNull();
    expect(section.textContent).toContain('<b>Sam</b>');

    const first = section.querySelector<HTMLElement>('[data-held="bk-1"]') ?? section;
    fireEvent.click(within(first).getByRole('button', { name: 'Approve' }));
    await screen.findByText(/Approved: it is booked and the invitation has gone out/);
    expect(server.calls.filter((c) => c.op === 'booking.approve').map((c) => c.input)).toEqual([
      { slug: 'front-desk', id: 'bk-1' },
    ]);

    const second = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-held="bk-2"]');
      if (!el || document.querySelector('[data-held="bk-1"]')) throw new Error('waiting for the list');
      return el;
    });
    fireEvent.click(within(second).getByRole('button', { name: 'Turn it down' }));
    await screen.findByText(/Turned down. Nothing was booked/);
    expect(server.calls.filter((c) => c.op === 'booking.refuse').map((c) => c.input)).toEqual([
      { slug: 'front-desk', id: 'bk-2' },
    ]);
    expect(server.calls.filter((c) => c.op === 'booking.approve')).toHaveLength(1);
  });

  it('says what a request is about, and who made it', async () => {
    const mine = { ...bookingRow('bk-mine'), origin: 'operator' as const };
    const server = fakeBookingServer([
      { row: mine, name: 'Alex Example', title: '<b>Portfolio review</b>' },
      { row: bookingRow('bk-theirs'), name: 'Sam Example', title: 'Intro call' },
    ]);
    renderScreen(<HeldBookings slug="front-desk" />, { services: fakeServices({ client: server.client }) });
    const section = await screen.findByTestId('held-bookings');
    const made = section.querySelector<HTMLElement>('[data-held="bk-mine"]');
    if (!made) throw new Error('missing request');
    expect(made.querySelector('.untrusted')?.textContent).toContain('<b>Portfolio review</b>');
    expect(made.textContent).toContain('You made this one.');
    expect(made.textContent).not.toContain('The assistant offered');
    const theirs = section.querySelector('[data-held="bk-theirs"]');
    expect(theirs?.querySelector('.untrusted')?.textContent).toContain('Intro call');
    expect(theirs?.textContent).toContain('The assistant offered this time');
    // The email box gives the focus back to Approve on Cancel.
    fireEvent.click(within(made).getByRole('button', { name: 'Approve' }));
    fireEvent.click(within(made).getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(within(made).getByRole('button', { name: 'Approve' }));
  });

  it('offers the way to the calendar on Home only, not on the calendar itself', async () => {
    const services = () => fakeServices({ client: fakeBookingServer([]).client });
    const home = renderScreen(<TodayMeetings slug="front-desk" calendarLink />, { services: services() });
    expect((await screen.findByRole('link', { name: 'Open the calendar' })).getAttribute('href')).toBe('/calendar');
    home.unmount();
    renderScreen(<Calendar />, { services: services(), path: CALENDAR_PATH });
    await screen.findByText('No meetings today.');
    expect(screen.queryByRole('link', { name: 'Open the calendar' })).toBeNull();
  });

  it('shows an expired request in words and a booked one with its video link', async () => {
    const booked = { ...bookingRow('bk-v', 'booked'), invites_go_out: true, meeting_url: 'https://meet.example/abc' };
    const server = fakeBookingServer([...held(), { row: booked, name: 'Riley', email: 'riley@example.com' }]);
    renderScreen(<Calendar />, { services: fakeServices({ client: server.client }), path: CALENDAR_PATH });
    const expired = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-booking="bk-3"]');
      if (!el) throw new Error('waiting');
      return el;
    });
    expect(expired.textContent).toContain('Expired — its time passed without an answer');
    expect(within(expired).queryByRole('button', { name: 'Approve' })).toBeNull();
    const video = document.querySelector<HTMLElement>('[data-booking="bk-v"]');
    expect(video?.querySelector('[data-video-link]')?.textContent).toContain('https://meet.example/abc');
    expect(video?.textContent).toContain('Invitations sent to 1 attendee; video link added.');
    const requested = document.querySelector<HTMLElement>('[data-booking="bk-1"]');
    expect(requested?.textContent).toContain('Waiting for your yes');
  });
  it('PANT-3434: a meeting that has started offers no cancel', async () => {
    const past = { ...bookingRow('bk-past', 'booked'), slot_start: '2020-01-01T10:00:00.000Z' };
    const server = fakeBookingServer([
      { row: past, name: 'Pat', email: 'pat@example.com' },
      { row: bookingRow('bk-future', 'booked'), name: 'Fran', email: 'fran@example.com' },
    ]);
    renderScreen(<Calendar />, { services: fakeServices({ client: server.client }), path: CALENDAR_PATH });
    const future = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-booking="bk-future"]');
      if (!el) throw new Error('waiting');
      return el;
    });
    expect(within(future).getByRole('button', { name: 'Cancel meeting' })).toBeTruthy();
    const started = document.querySelector<HTMLElement>('[data-booking="bk-past"]');
    if (!started) throw new Error('missing started booking');
    expect(within(started).queryByRole('button', { name: 'Cancel meeting' })).toBeNull();
    expect(hasStarted(past, Date.parse('2020-01-01T10:00:00.000Z'))).toBe(true);
    expect(hasStarted(past, Date.parse('2020-01-01T09:59:59.000Z'))).toBe(false);
  });

  it('PANT-3434: the video link opens in a new tab, and only for http(s)', async () => {
    const booked = { ...bookingRow('bk-v', 'booked'), invites_go_out: true, meeting_url: 'https://meet.example/abc' };
    const server = fakeBookingServer([{ row: booked, name: 'Riley', email: 'riley@example.com' }]);
    renderScreen(<Calendar />, { services: fakeServices({ client: server.client }), path: CALENDAR_PATH });
    const link = await screen.findByRole('link', { name: 'https://meet.example/abc' });
    expect(link.getAttribute('href')).toBe('https://meet.example/abc');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(videoHref('javascript:alert(1)')).toBeNull();
    expect(videoHref('not a url')).toBeNull();
    expect(videoHref(null)).toBeNull();
  });

  it('PANT-3434: caller name, email and note are label and value rows, not boxes', async () => {
    const server = fakeBookingServer([
      { row: bookingRow('bk-rows', 'requested'), name: 'Alex', email: 'alex@example.com', note: 'Redesign' },
    ]);
    renderScreen(<Calendar />, { services: fakeServices({ client: server.client }), path: CALENDAR_PATH });
    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-booking="bk-rows"]');
      if (!el) throw new Error('waiting');
      return el;
    });
    const fields = card.querySelector('.booking-fields');
    expect(fields).not.toBeNull();
    const rows = [...(fields?.querySelectorAll<HTMLElement>('.untrusted') ?? [])];
    expect(rows.map((row) => row.querySelector('.tag')?.textContent)).toEqual([
      'Caller name',
      'Caller email',
      'Booking note',
    ]);
    // Rows, not the one-line inline boxes they were before.
    expect(rows.every((row) => !row.classList.contains('inline'))).toBe(true);
  });

  it('PANT-3434: the New meeting button sits in its own spaced row', async () => {
    const server = fakeBookingServer([{ row: bookingRow('bk-1', 'requested'), name: 'Alex' }]);
    renderScreen(<Calendar />, { services: fakeServices({ client: server.client }), path: CALENDAR_PATH });
    const button = await screen.findByRole('button', { name: 'New meeting' });
    expect(button.parentElement?.classList.contains('bookings-new')).toBe(true);
  });

  it('PANT-3434: a cancelled booking says nothing about invitations and shows no video link', async () => {
    const cancelled = {
      ...bookingRow('bk-c', 'cancelled'),
      invites_go_out: true,
      meeting_url: 'https://meet.example/gone',
    };
    const server = fakeBookingServer([{ row: cancelled, name: 'Casey', email: 'casey@example.com' }]);
    renderScreen(<Calendar />, { services: fakeServices({ client: server.client }), path: CALENDAR_PATH });
    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-booking="bk-c"]');
      if (!el) throw new Error('waiting');
      return el;
    });
    expect(card.textContent).toContain('Cancelled');
    expect(card.textContent).not.toContain('Invitations');
    expect(card.querySelector('[data-invites]')).toBeNull();
    expect(card.querySelector('[data-video-link]')).toBeNull();
    expect(card.textContent).not.toContain('meet.example/gone');
  });
});
