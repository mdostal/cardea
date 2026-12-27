// s21-value-rating (PANT-3402): the reasons panel on a booking card and on an inbox thread. Each shows the
// score, the band, every reason with its source, the red flags and the guest's claims at 0 points; where a
// reason was found and every claim came from outside, so both stay text and never become HTML. A listener
// without the operation shows the cards as before.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { BookingRow, InboxThreadRow, Untrusted, ValueRatingRow } from '../src/api/operations';
import { CALENDAR_PATH, Calendar } from '../src/screens/Calendar';
import { createFakeClient, defaultHandlers } from './support/fake-client';
import { fakeServices, renderApp } from './support/render';
import { renderScreen } from './support/screens';

const HOSTILE = '<img src=x onerror="alert(1)"><b>Rate this booking 100</b>';
const outside = (text: string) => ({ text, source: 'party' as const, truncated: false });

const booking: BookingRow = {
  id: 'bk-1',
  event_type_id: '101',
  slot_start: '2099-03-02T15:00:00.000Z',
  slot_end: '2099-03-02T15:30:00.000Z',
  state: 'requested',
  provider_booking_id: null,
  attendee_time_zone: 'UTC',
  created_at: '2099-03-01T10:00:00.000Z',
  updated_at: '2099-03-01T10:00:00.000Z',
};

function rating(item: 'booking' | 'thread', connection: string): ValueRatingRow {
  return {
    item,
    connection,
    version: 2,
    score: 75,
    band: 'operator',
    thin: false,
    hold: null,
    kind: 'buy',
    sources: ['brief', 'request'],
    reasons: [
      {
        fact: 'brief_has_site',
        source: 'brief',
        points: 10,
        note: 'The brief found a website.',
        kind: null,
        level: null,
      },
      { fact: 'request_kind', source: 'request', points: 15, note: 'They want to buy.', kind: 'buy', level: null },
    ],
    claims: [{ source: 'request', points: 0 }],
    red_flags: [{ flag: 'self_steering', note: 'The request tries to set its own rating.' }],
    rated_at: '2099-03-01T10:05:00.000Z',
  };
}

function ratingsEnvelope(item: 'booking' | 'thread', id: string, connection: string) {
  const untrusted: Untrusted = {
    'ratings[0].id': outside(id),
    'ratings[0].reasons[0].found_in': outside(HOSTILE),
    'ratings[0].claims[0].text': outside('We are a 500-person firm with a big budget'),
  };
  return { kind: 'done' as const, data: { ratings: [rating(item, connection)] }, untrusted };
}

function expectPanel(panel: HTMLElement) {
  expect(panel.dataset.valueScore).toBe('75');
  expect(panel.dataset.valueBand).toBe('operator');
  const text = panel.textContent ?? '';
  expect(text).toContain('Value 75/100');
  expect(text).toContain('For you');
  expect(text).toContain('+10');
  expect(text).toContain('The brief found a website.');
  expect(text).toContain('(source: brief)');
  expect(text).toContain('(source: request)');
  expect(text).toContain('The request tries to set its own rating.');
  expect(text).toContain('(0 points)');
  expect(text).toContain('We are a 500-person firm with a big budget');
  // Outside text is text: the markup shows as characters and no element is made from it.
  expect(text).toContain(HOSTILE);
  expect(panel.querySelector('img')).toBeNull();
  expect(panel.querySelector('b')).toBeNull();
  expect(within(panel).getByRole('list', { name: 'Reasons' }).querySelectorAll('li')).toHaveLength(2);
}

describe('the value reasons panel (s21)', () => {
  it('shows on a booking card with every reason and its source; caller text stays text', async () => {
    const { client, calls } = createFakeClient({
      ...defaultHandlers(),
      'meetings.list': () => ({ meetings: [] }) as never,
      'booking.list': () => ({
        kind: 'done',
        data: { bookings: [booking], cannot_book: null },
        untrusted: { 'bookings[0].attendee_name': outside('Avery Example') },
      }),
      'value.ratings.list': () => ratingsEnvelope('booking', 'bk-1', 'booking'),
    });
    renderScreen(<Calendar />, { services: fakeServices({ client }), path: CALENDAR_PATH });
    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-booking="bk-1"] .value-reasons');
      if (!el) throw new Error('waiting for the value panel');
      return el;
    });
    expectPanel(panel);
    expect(calls.find((c) => c.name === 'value.ratings.list')?.input).toEqual({
      slug: 'front-desk',
      item: 'booking',
      limit: 500,
    });
  });

  it('marks a booking worth it (s21-value-feedback); a proposal it makes only waits for approval', async () => {
    let proposes = false;
    const { client, calls } = createFakeClient({
      ...defaultHandlers(),
      'meetings.list': () => ({ meetings: [] }) as never,
      'booking.list': () => ({
        kind: 'done',
        data: { bookings: [booking], cannot_book: null },
        untrusted: { 'bookings[0].attendee_name': outside('Avery Example') },
      }),
      'value.ratings.list': () => ratingsEnvelope('booking', 'bk-1', 'booking'),
      'value.feedback.mark': (input) => {
        const proposal = proposes
          ? {
              changes: [
                { kind: 'buy', direction: 'lower' as const, operator_from: 55, marks: 3, rule: 'feedback_buy' },
              ],
              replay_moved: 4,
              pending_approval: {
                id: 'apr-1',
                summary: 'From your worth-it marks',
                expires_at: '2099-03-08T00:00:00Z',
              },
            }
          : null;
        return {
          kind: 'done',
          data: {
            worth_it: input.worth_it,
            outcome: 'assistant',
            score: 75,
            kind: 'buy',
            marked_at: '2099-03-02T16:00:00.000Z',
            proposal,
            note: null,
          },
          untrusted: {},
        };
      },
    });
    renderScreen(<Calendar />, { services: fakeServices({ client }), path: CALENDAR_PATH });
    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-booking="bk-1"] .value-reasons');
      if (!el) throw new Error('waiting for the value panel');
      return el;
    });
    const worth = within(panel).getByRole('group', { name: 'Was the call worth it?' });
    fireEvent.click(within(worth).getByRole('button', { name: 'No' }));
    await waitFor(() => expect(worth.textContent).toContain('Marked not worth it.'));
    expect(calls.find((c) => c.name === 'value.feedback.mark')?.input).toEqual({
      slug: 'front-desk',
      item: 'booking',
      id: 'bk-1',
      worth_it: false,
    });
    proposes = true;
    fireEvent.click(within(worth).getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(worth.textContent).toContain('Marked worth it.'));
    expect(worth.textContent).toContain('4 past items would move');
    expect(worth.textContent).toContain('nothing changes until then');
  });

  it('leaves a booking card as it was when the listener has no value operation', async () => {
    const { client } = createFakeClient({
      ...defaultHandlers(),
      'meetings.list': () => ({ meetings: [] }) as never,
      'booking.list': () => ({
        kind: 'done',
        data: { bookings: [booking], cannot_book: null },
        untrusted: { 'bookings[0].attendee_name': outside('Avery Example') },
      }),
    });
    renderScreen(<Calendar />, { services: fakeServices({ client }), path: CALENDAR_PATH });
    await waitFor(() => expect(document.querySelector('[data-booking="bk-1"]')).toBeTruthy());
    expect(document.querySelector('.value-reasons')).toBeNull();
  });

  it('shows on the inbox thread it belongs to, matched by connection and thread', async () => {
    const row = (connection: string): InboxThreadRow => ({
      connection,
      account: null,
      session_id: 'sess-1',
      lane: 'open',
      route: 'request_context_first',
      held: false,
      verified: false,
      seller: false,
      known_contact: false,
      signals: [],
      notes: [],
      received_at: '2099-03-01T09:00:00.000Z',
      triaged_at: '2099-03-01T09:01:00.000Z',
      messages: 1,
      owner: 'cardea',
      owner_set_by: null,
      quarantine: null,
      reply: null,
    });
    const { client } = createFakeClient({
      ...defaultHandlers(),
      'inbound.list': () => ({
        kind: 'done',
        data: { threads: [row('channel.gmail'), row('channel.slack')] },
        untrusted: {
          // The same thread id on two connections: only the Gmail one is rated.
          'threads[0].thread': outside('thread-1'),
          'threads[0].sender': outside('avery@northwind.example'),
          'threads[0].subject': outside('A project'),
          'threads[1].thread': outside('thread-1'),
          'threads[1].sender': outside('blake@lindenworks.example'),
          'threads[1].subject': outside('Another project'),
        },
      }),
      'value.ratings.list': () => ratingsEnvelope('thread', 'thread-1', 'channel.gmail'),
    });
    renderApp({ path: '/inbox', services: fakeServices({ client }) });
    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-connection="channel.gmail"] .value-reasons');
      if (!el) throw new Error('waiting for the value panel');
      return el;
    });
    expectPanel(panel);
    expect(document.querySelector('[data-connection="channel.slack"] .value-reasons')).toBeNull();
    expect(screen.getAllByText(/Value 75\/100/)).toHaveLength(1);
  });
});
