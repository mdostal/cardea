// PANT-3644: "j" and "k" move a visible row focus through a list, Enter opens the row, and the buttons of the row in
// focus answer their key only while that row has the focus. Approve and Turn it down stay one press per change.
// In Messages several can be ticked and marked read together, and the count is said once.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { BookingRow } from '../../src/api/operations';
import { markedWords } from '../../src/screens/Messages';
import { createFakeClient, defaultHandlers, type Handlers } from '../support/fake-client';
import { callRow, done, ENDED, messageRow, messagesUntrusted, messageText } from '../support/records';
import { fakeServices, renderApp } from '../support/render';

afterEach(() => window.localStorage.clear());

const outside = (text: string) => ({ text, source: 'party' as const, truncated: false });

function booking(id: string): BookingRow {
  return {
    id,
    event_type_id: '101',
    slot_start: '2999-01-01T14:00:00.000Z',
    slot_end: '2999-01-01T14:30:00.000Z',
    state: 'requested',
    provider_booking_id: null,
    attendee_time_zone: 'UTC',
    created_at: '2026-12-15T10:00:00.000Z',
    updated_at: '2026-12-15T10:00:00.000Z',
  };
}

function home() {
  const fake = createFakeClient({
    ...defaultHandlers(),
    'calls.list': () => done({ calls: [callRow(1, ENDED, 5)] }, {}),
    'replies.list': () => ({ replies: [{ id: 'r-1' }] }),
    'messages.list': () => ({ messages: [] }),
    'approvals.list': () => ({ approvals: [] }),
    'meetings.list': () => done({ meetings: [] }, {}),
    'booking.list': () =>
      done(
        { bookings: [booking('bk-1'), booking('bk-2')] },
        {
          'bookings[0].attendee_name': outside('Alex Example'),
          'bookings[0].attendee_email': outside('alex@example.com'),
          'bookings[1].attendee_name': outside('Robin Example'),
          'bookings[1].attendee_email': outside('robin@example.com'),
        },
      ),
    'booking.approve': ({ id }: { id: string }) => ({ id, state: 'booked' }),
    'booking.refuse': ({ id }: { id: string }) => ({ id, state: 'refused' }),
  } as unknown as Handlers);
  const app = renderApp({ width: 1200, path: '/home', services: fakeServices({ client: fake.client }) });
  return { ...app, calls: fake.calls };
}

const held = (id: string) => document.querySelector(`[data-held="${id}"]`) as HTMLElement;

describe('PANT-3644 row focus on Home under "Waiting for you"', () => {
  it('steps through the rows, shows the keys of the row in focus, and Enter opens it', async () => {
    const user = userEvent.setup();
    const { location } = home();
    const waiting = await screen.findByRole('region', { name: 'Waiting for you' });
    await waitFor(() => expect(held('bk-2')).toBeTruthy());
    await user.keyboard('j');
    expect(document.activeElement).toBe(held('bk-1'));
    // The buttons of the row in focus carry their key; it is drawn next to the label, not added to its name.
    const approve = within(held('bk-1')).getByRole('button', { name: 'Approve' });
    expect(approve.getAttribute('data-row-key')).toBe('y');
    expect(approve.getAttribute('aria-keyshortcuts')).toBe('y');
    expect(within(held('bk-1')).getByRole('button', { name: 'Turn it down' }).getAttribute('data-row-key')).toBe('n');
    await user.keyboard('j');
    expect(document.activeElement).toBe(held('bk-2'));
    await user.keyboard('j');
    // A row that is a link takes the focus on the link itself.
    expect(document.activeElement).toBe(within(waiting).getByRole('link', { name: /repl/ }));
    await user.keyboard('kk');
    expect(document.activeElement).toBe(held('bk-1'));
    await user.keyboard('{Enter}');
    expect(location.history.at(-1)).toBe('/approvals/bk-1');
  });

  it('answers "y" and "n" only in the row in focus, one press for one change, never on a held key', async () => {
    const user = userEvent.setup();
    const { calls } = home();
    await screen.findByRole('region', { name: 'Waiting for you' });
    await waitFor(() => expect(held('bk-2')).toBeTruthy());
    const decided = () => calls.filter((c) => c.name === 'booking.approve' || c.name === 'booking.refuse');

    // Nothing in focus: the keys do nothing.
    await user.keyboard('yn');
    expect(decided()).toEqual([]);

    await user.keyboard('jj');
    expect(document.activeElement).toBe(held('bk-2'));
    // Holding the key down still decides once.
    await user.keyboard('{y>4/}');
    await waitFor(() => expect(decided()).toHaveLength(1));
    expect(decided()[0]).toMatchObject({ name: 'booking.approve', input: { id: 'bk-2' } });
    await waitFor(() => expect(screen.getByText(/Approved: it is booked/)).toBeTruthy());

    held('bk-1').focus();
    await user.keyboard('n');
    await waitFor(() => expect(decided()).toHaveLength(2));
    expect(decided()[1]).toMatchObject({ name: 'booking.refuse', input: { id: 'bk-1' } });
  });
});

function messages() {
  const rows = [messageRow(1, false, 10), messageRow(2, false, 20), messageRow(3, false, 30), messageRow(4, true, 40)];
  const fake = createFakeClient({
    ...defaultHandlers(),
    'messages.list': () => done({ messages: rows }, messagesUntrusted([1, 2, 3, 4].map(messageText))),
    'messages.mark_read': ({ id }: { id: string }) => ({ id, read_at: '2026-12-12T12:05:00.000Z', changed: true }),
  } as unknown as Handlers);
  const app = renderApp({ width: 1200, path: '/messages', services: fakeServices({ client: fake.client }) });
  return { ...app, calls: fake.calls };
}

const card = (id: string) => document.querySelector(`[data-message="${id}"]`) as HTMLElement;
const marked = (calls: { name: string; input: unknown }[]) =>
  calls.filter((c) => c.name === 'messages.mark_read').map((c) => (c.input as { id: string }).id);

describe('PANT-3644 Messages', () => {
  it('ticks several and marks them read together, saying the count once', async () => {
    const user = userEvent.setup();
    const { calls } = messages();
    await waitFor(() => expect(card('m-3')).toBeTruthy());
    const status = document.querySelector('.messages-said') as HTMLElement;
    expect(status.getAttribute('role')).toBe('status');
    expect(status.textContent).toBe('');
    expect(screen.getByRole('button', { name: 'Mark ticked read' }).hasAttribute('disabled')).toBe(true);

    await user.click(within(card('m-1')).getByRole('checkbox', { name: 'Tick this message' }));
    // "j" steps on from the row the focus is in; "x" ticks the message whose row has the focus.
    await user.keyboard('j');
    expect(document.activeElement).toBe(card('m-2'));
    await user.keyboard('j');
    expect(document.activeElement).toBe(card('m-3'));
    // Held down, it ticks once rather than flipping the box on every repeat.
    await user.keyboard('{x>4/}');
    expect((within(card('m-3')).getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    expect(status.textContent).toBe('');

    await user.click(screen.getByRole('button', { name: 'Mark 2 ticked read' }));
    await waitFor(() => expect(status.textContent).toBe('2 messages marked read.'));
    expect(marked(calls)).toEqual(['m-1', 'm-3']);
    // Said in one status line, not once per message.
    expect(screen.getAllByRole('status').filter((one) => /marked read/.test(one.textContent ?? ''))).toHaveLength(1);
    expect(within(card('m-1')).queryByRole('checkbox')).toBeNull();
  });

  it('"r" marks the message in focus read, Enter opens it, and the keys stay quiet outside a row', async () => {
    const user = userEvent.setup();
    const { calls, location } = messages();
    await waitFor(() => expect(card('m-2')).toBeTruthy());
    await user.keyboard('rx');
    expect(marked(calls)).toEqual([]);
    await user.keyboard('jj');
    expect(document.activeElement).toBe(card('m-2'));
    await user.keyboard('r');
    await waitFor(() => expect(marked(calls)).toEqual(['m-2']));
    card('m-1').focus();
    await user.keyboard('{Enter}');
    expect(location.history.at(-1)).toBe('/calls/c-1');
  });

  it('says one or many in plain words', () => {
    expect(markedWords(1)).toBe('1 message marked read.');
    expect(markedWords(3)).toBe('3 messages marked read.');
  });
});
