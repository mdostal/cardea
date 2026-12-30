// PANT-3419: Home is the first screen after sign-in. It shows what waits for you with the action in place (held
// booking requests, approvals, held replies, new messages), today's meetings, and the last conversations with a
// one-line summary. Caller text stays marked and is rendered as text only. A held booking also shows on Approvals.
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { BookingRow, MeetingRow } from '../../src/api/operations';
import { createFakeClient, defaultHandlers, type Handlers } from '../support/fake-client';
import { callRow, done, ENDED, FORWARDED, messageRow, messagesUntrusted, messageText } from '../support/records';
import { fakeServices, renderApp } from '../support/render';

const outside = (text: string) => ({ text, source: 'party' as const, truncated: false });

function booking(id: string, state: BookingRow['state']): BookingRow {
  return {
    id,
    event_type_id: '101',
    slot_start: '2999-01-01T14:00:00.000Z',
    slot_end: '2999-01-01T14:30:00.000Z',
    state,
    provider_booking_id: null,
    attendee_time_zone: 'UTC',
    created_at: '2026-12-15T10:00:00.000Z',
    updated_at: '2026-12-15T10:00:00.000Z',
  };
}

function todayAt(hour: number): string {
  const at = new Date();
  at.setHours(hour, 0, 0, 0);
  return at.toISOString();
}

function meeting(id: string, starts: string): MeetingRow {
  return {
    id,
    origin: 'invitation',
    starts_at: starts,
    ends_at: starts,
    state: 'scheduled',
    reason: null,
    platform: 'google_meet',
    way_in: 'link',
    joiner: null,
  };
}

function handlers(extra: Partial<Handlers> = {}): Handlers {
  const one = callRow(1, FORWARDED, 5);
  const two = callRow(2, ENDED, 50);
  return {
    ...defaultHandlers(),
    'calls.list': () =>
      done(
        { calls: [one, two] },
        {
          'calls[0].caller_name': outside('Dana <i>Example</i>'),
          'calls[0].about': { text: '<b>Wants</b> a quote for the roof', source: 'summary', truncated: false },
        },
      ),
    'replies.list': () => ({ replies: [] }),
    'messages.list': () => ({ messages: [] }),
    'approvals.list': () => ({ approvals: [] }),
    'booking.list': () => done({ bookings: [] }, {}),
    'meetings.list': () => done({ meetings: [] }, {}),
    ...extra,
  } as Handlers;
}

describe('PANT-3419 Home', () => {
  it('is where an unknown address and a fresh start land', async () => {
    const { location } = renderApp({
      path: '/',
      services: fakeServices({ client: createFakeClient(handlers()).client }),
    });
    await waitFor(() => expect(location.history.at(-1)).toBe('/home'));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Home');
  });

  it('shows what waits, with the action in place, and the counts in plain words', async () => {
    const texts = [1].map(messageText);
    const fake = createFakeClient(
      handlers({
        'booking.list': () =>
          done(
            { bookings: [booking('bk-1', 'requested'), booking('bk-2', 'booked')] },
            { 'bookings[0].attendee_name': outside('Alex Example'), 'bookings[1].attendee_name': outside('Sam') },
          ),
        'approvals.list': () => ({
          approvals: [
            {
              id: 'apr-0001',
              summary: 'Raise front-desk to responding',
              surface: 'api',
              expires_at: '2999-01-01T00:00:00Z',
            },
          ],
        }),
        'replies.list': () => ({ replies: [{ id: 'r-1' }, { id: 'r-2' }] }),
        'messages.list': () => done({ messages: [messageRow(1, false, 10)] }, messagesUntrusted(texts)),
      } as unknown as Partial<Handlers>),
    );
    renderApp({ path: '/home', services: fakeServices({ client: fake.client }) });
    const waiting = await screen.findByRole('region', { name: 'Waiting for you' });
    // The held booking with its buttons; the booked one is not waiting.
    await waitFor(() => expect(within(waiting).getByRole('button', { name: 'Approve' })).toBeTruthy());
    expect(within(waiting).getByRole('button', { name: 'Turn it down' })).toBeTruthy();
    expect(waiting.textContent).toContain('Alex Example');
    expect(waiting.textContent).not.toContain('Sam');
    // The approval, decided here.
    await waitFor(() => expect(waiting.querySelector('[data-approval-id="apr-0001"]')).toBeTruthy());
    await waitFor(() =>
      expect(within(waiting).getByRole('link', { name: '2 replies wait for your yes' })).toBeTruthy(),
    );
    await waitFor(() => expect(within(waiting).getByRole('link', { name: '1 new message' })).toBeTruthy());
    expect(within(waiting).queryByText('Nothing waits for you')).toBeNull();
    // Home's menu entry carries the counts.
    const home = within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: /^Home/ });
    await waitFor(() => expect(within(home).getByTestId('waiting-badge')).toBeTruthy());
    const badge = within(home).getByTestId('waiting-badge');
    await waitFor(() => expect(badge.textContent).toContain('1 waiting for approval, 1 booking waits for your yes'));
  });

  it('says so when nothing waits', async () => {
    renderApp({ path: '/home', services: fakeServices({ client: createFakeClient(handlers()).client }) });
    await screen.findByText('Nothing waits for you');
  });

  it('PANT-3425 says how things stand in one line, and puts what waits above what is left to set up', async () => {
    const row = { ...callRow(3, ENDED, 1), started_at: new Date().toISOString() };
    const fake = createFakeClient(
      handlers({
        'calls.list': () => done({ calls: [row] }, {}),
        'booking.list': () => done({ bookings: [booking('bk-1', 'requested'), booking('bk-2', 'booked')] }, {}),
        'settings.show': () => ({
          receptionist: 'front-desk',
          revision: 1,
          settings: [{ setting: 'response_rules.may_respond', value: false }],
          adapters: [],
        }),
      } as unknown as Partial<Handlers>),
    );
    renderApp({ path: '/home', services: fakeServices({ client: fake.client }) });
    const strip = await screen.findByRole('list', { name: 'Right now' });
    expect(await screen.findByRole('heading', { level: 1, name: /is not answering people yet/ })).toBeTruthy();
    await waitFor(() => expect(strip.textContent).toMatch(/1 conversation today/));
    await waitFor(() => expect(strip.textContent).toMatch(/1 booked ahead/));
    const waiting = screen.getByRole('region', { name: 'Waiting for you' });
    const steps = await screen.findByRole('region', { name: 'Get it ready' });
    expect(waiting.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(waiting).queryByRole('heading', { name: /Waiting for your yes/ })).toBeNull();
    expect(document.title).toBe('Home · front-desk · Cardea');
  });

  it('PANT-3425 a list that could not be read offers another try', async () => {
    let tries = 0;
    const fake = createFakeClient(
      handlers({
        'calls.list': () => {
          tries += 1;
          if (tries <= 2) throw new Error('down');
          return done({ calls: [callRow(4, ENDED, 5)] }, {});
        },
      } as unknown as Partial<Handlers>),
    );
    renderApp({ path: '/home', services: fakeServices({ client: fake.client }) });
    const last = await screen.findByRole('region', { name: 'Last conversations' });
    await within(last).findByText('The conversations could not be read.');
    within(last).getByRole('button', { name: 'Try again' }).click();
    await waitFor(() => expect(last.querySelectorAll('[data-call]')).toHaveLength(1));
  });

  it("lists today's meetings, and the last conversations in plain words with a one-line summary as text", async () => {
    const fake = createFakeClient(
      handlers({
        'meetings.list': () =>
          done(
            { meetings: [meeting('m-1', todayAt(15)), meeting('m-2', '2999-01-01T09:00:00.000Z')] },
            { 'meetings[0].title': outside('Roof quote') },
          ),
      } as unknown as Partial<Handlers>),
    );
    renderApp({ path: '/home', services: fakeServices({ client: fake.client }) });
    const today = await screen.findByRole('region', { name: "Today's meetings" });
    await waitFor(() => expect(today.querySelector('[data-meeting="m-1"]')).toBeTruthy());
    expect(today.querySelector('[data-meeting="m-2"]')).toBeNull();
    expect(today.textContent).toContain('Roof quote');

    const last = screen.getByRole('region', { name: 'Last conversations' });
    await waitFor(() => expect(last.querySelectorAll('[data-call]')).toHaveLength(2));
    const first = last.querySelector('[data-call="c-0001"]') as HTMLElement;
    expect(first.textContent).toContain('Phone call');
    expect(first.textContent).toContain('Put through to front-desk');
    expect(first.textContent).not.toMatch(/carrier-speech|m-1|channel\./);
    await waitFor(() => expect(first.textContent).toContain('<b>Wants</b> a quote for the roof'));
    // The summary is text, never markup, and keeps its quiet mark for a screen reader.
    expect(first.querySelector('b, i')).toBeNull();
    expect(first.textContent).toContain('Dana <i>Example</i>');
    expect([...first.querySelectorAll('.untrusted .visually-hidden')].at(-1)?.textContent).toMatch(
      /written by the model/i,
    );
    // One read for the whole list, not one more for each call (PANT-3425).
    expect(fake.calls.filter((call) => call.name === 'calls.show')).toEqual([]);
    expect(within(first).getByRole('link').getAttribute('href')).toBe('/calls/c-0001');
    expect(last.querySelector('[data-call="c-0002"]')?.textContent).toContain('Ended: limit reached');
  });
});

describe('PANT-3419 a held booking shows on Approvals', () => {
  it('lists it with its buttons, and "Nothing waits for approval" only when nothing waits', async () => {
    const fake = createFakeClient(
      handlers({
        'booking.list': () =>
          done({ bookings: [booking('bk-1', 'requested')] }, { 'bookings[0].attendee_name': outside('Alex Example') }),
      } as unknown as Partial<Handlers>),
    );
    const app = renderApp({ path: '/approvals', services: fakeServices({ client: fake.client }) });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy());
    expect(screen.queryByText('Nothing waits for approval')).toBeNull();
    app.unmount();

    renderApp({ path: '/approvals', services: fakeServices({ client: createFakeClient(handlers()).client }) });
    await screen.findByText('Nothing waits for approval');
  });
});

it('links the first phone call once even when it is outside the recent page', async () => {
  const open = () =>
    renderApp({
      path: '/home',
      services: fakeServices({
        client: createFakeClient(
          handlers({
            'calls.list': () => done({ calls: [], first_phone_id: 'old-call' }, {}),
          }),
        ).client,
      }),
    });
  const first = open();
  expect((await screen.findByRole('link', { name: 'Read the call' })).getAttribute('href')).toBe('/calls/old-call');
  first.unmount();
  open();
  const empty = await screen.findByText('No conversations yet');
  expect(empty.parentElement?.querySelector('.menu-icon')).toBeTruthy();
  expect((await screen.findByText('Nothing waits for you')).parentElement?.querySelector('.menu-icon')).toBeNull();
  expect(screen.queryByText('Read the call')).toBeNull();
});
