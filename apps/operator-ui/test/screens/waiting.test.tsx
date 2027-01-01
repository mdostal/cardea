// PANT-3615: "waiting" has one meaning in the whole app, counted in one place (`useWaiting`): approvals that have not
// expired and the selected receptionist's held booking requests. Home's menu entry, Home's "Waiting for you" and
// Conversations say the same number, and follow a decision without a reload.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { BookingRow } from '../../src/api/operations';
import { createFakeClient, defaultHandlers, type Handlers } from '../support/fake-client';
import { done } from '../support/records';
import { fakeServices, renderApp } from '../support/render';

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

const approval = (id: string, summary: string) => ({ id, summary, surface: 'api', expires_at: '2999-01-01T00:00:00Z' });

/** Two approvals and one held booking; deciding either changes what the server answers next. */
function server() {
  const state = {
    approvals: [approval('apr-0001', 'Raise front-desk to responding'), approval('apr-0002', 'Rotate the token')],
    bookings: [booking('bk-1', 'requested'), booking('bk-2', 'booked')],
  };
  const fake = createFakeClient({
    ...defaultHandlers(),
    'approvals.list': () => ({ approvals: state.approvals }),
    'booking.list': () => done({ bookings: state.bookings }, {}),
    'booking.refuse': (input: { id: string }) => {
      state.bookings = state.bookings.map((one) => (one.id === input.id ? { ...one, state: 'refused' } : one));
      return { booking: state.bookings.find((one) => one.id === input.id) };
    },
    'replies.list': () => ({ replies: [] }),
  } as unknown as Handlers);
  return { state, fake };
}

const nav = () => screen.getByRole('navigation', { name: 'Main' });
const menuCount = () => within(within(nav()).getByRole('link', { name: /^Home/ })).queryByTestId('waiting-badge');
const homeCount = () => screen.queryByTestId('home-waiting-count');
const conversationsCount = () => screen.queryByTestId('waiting-link');
/** The number shown; the words for a screen reader sit beside it. */
const digits = (el: Element | null) =>
  [...(el?.querySelectorAll('[aria-hidden="true"]') ?? [])].at(-1)?.textContent ?? '';

async function openConversations() {
  fireEvent.click(within(nav()).getByRole('link', { name: /^Conversations/ }));
  await screen.findByRole('heading', { level: 1, name: /^Conversations/ });
}

async function openHome() {
  fireEvent.click(within(nav()).getByRole('link', { name: /^Home/ }));
  await screen.findByRole('region', { name: 'Waiting for you' });
}

describe('PANT-3615 one count of what waits', () => {
  it('given two approvals and one held booking, Home, the menu and Conversations all say 3', async () => {
    const { fake } = server();
    renderApp({ path: '/home', width: 1440, services: fakeServices({ client: fake.client }) });
    await waitFor(() => expect(digits(homeCount())).toBe('3'));
    expect(digits(menuCount())).toBe('3');
    // Both parts are said in words, for a screen reader.
    expect(menuCount()?.textContent).toContain('2 waiting for approval, 1 booking waits for your yes');
    await openConversations();
    await waitFor(() => expect(digits(conversationsCount())).toBe('3'));
    expect(digits(menuCount())).toBe('3');
    // It leads to where they are decided.
    expect(
      within(conversationsCount() as HTMLElement)
        .getByRole('link')
        .getAttribute('href'),
    ).toBe('/waiting');
  });

  it('given a booking is turned down, all three say 2 without a reload', async () => {
    const { fake } = server();
    renderApp({ path: '/home', width: 1440, services: fakeServices({ client: fake.client }) });
    await waitFor(() => expect(digits(homeCount())).toBe('3'));
    const waiting = screen.getByRole('region', { name: 'Waiting for you' });
    fireEvent.click(within(waiting).getByRole('button', { name: 'Turn it down' }));
    await waitFor(() => expect(digits(homeCount())).toBe('2'));
    await waitFor(() => expect(digits(menuCount())).toBe('2'));
    await openConversations();
    await waitFor(() => expect(digits(conversationsCount())).toBe('2'));
  });

  it('given an approval is decided elsewhere, all three say 2 when the list is read again', async () => {
    const { state, fake } = server();
    renderApp({ path: '/calls', width: 1440, services: fakeServices({ client: fake.client }) });
    await waitFor(() => expect(digits(conversationsCount())).toBe('3'));
    state.approvals = state.approvals.slice(1);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(digits(conversationsCount())).toBe('2'));
    expect(digits(menuCount())).toBe('2');
    await openHome();
    await waitFor(() => expect(digits(homeCount())).toBe('2'));
  });

  it('keeps zero on the Waiting heading when nothing waits', async () => {
    const { state, fake } = server();
    state.approvals = [];
    state.bookings = [];
    renderApp({ path: '/calls', width: 1440, services: fakeServices({ client: fake.client }) });
    await screen.findByRole('heading', { level: 1, name: /^Conversations/ });
    await waitFor(() => expect(fake.calls.some((c) => c.name === 'booking.list')).toBe(true));
    expect(digits(conversationsCount())).toBe('0');
    expect(menuCount()).toBeNull();
  });
});
