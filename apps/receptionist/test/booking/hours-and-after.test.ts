// PANT-3305 — found on a real test call: a Google calendar with no imported policy offered 7:36 PM and
// 12:06 AM, the receptionist left the meeting the moment the time was held, and it read out "America/Chicago".

import { afterEach, describe, expect, it } from 'vitest';
import { spokenZone } from '../../src/booking/format.js';
import { type BookingSessionOptions, createBookingSession } from '../../src/booking/index.js';
import { bookingDb } from '../support/booking-store.js';
import { fakeGoogle } from '../support/fake-google-booking.js';
import { hearOffer } from '../support/hear-offer.js';

const NOW = Date.parse('2026-12-15T21:06:41.000Z'); // Tuesday 15:06:41 in Chicago
const state = {
  turns: 1,
  history: [],
  facts: { name: 'Alex Example' },
  counters: {
    inputTokens: 0,
    outputTokens: 0,
    costUnits: 0,
    outputChars: 0,
    repeatedReplies: 0,
    dtmf: 0,
    modelFailures: 0,
    forwardsDowngraded: 0,
  },
  ended: false,
};

const local = (iso: string) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { day: get('weekday'), minutes: Number(get('hour')) * 60 + Number(get('minute')) };
};

describe('PANT-3305 the hours offered, and what happens after a time is held', () => {
  const closers: Array<() => void> = [];
  afterEach(() => {
    while (closers.length > 0) closers.pop()!();
  });

  async function session(more: Partial<BookingSessionOptions> = {}) {
    const { db, store } = await bookingDb();
    closers.push(() => db.close());
    const booking = createBookingSession({
      adapter: fakeGoogle().adapter,
      store,
      settings: {
        mode: 'hold',
        event_type: 'google-secondary-30m',
        days_ahead: 14,
        daily_limit: 5,
        time_zone: 'America/Chicago',
      },
      contact: { contactId: 'ct_example', assurance: 'claimed' },
      now: () => NOW,
      confirmedEmail: 'alex@example.com',
      ...more,
    });
    return { booking, store };
  }

  it('offers a bare calendar only on weekdays from nine to five, on the half hour', async () => {
    const { booking } = await session();
    const offered = await booking.refreshOffers(AbortSignal.timeout(5_000), 500);
    expect(offered.length).toBeGreaterThan(100);
    for (const { slot } of offered) {
      const { day, minutes } = local(slot.start);
      expect(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']).toContain(day);
      expect(minutes).toBeGreaterThanOrEqual(9 * 60);
      expect(minutes + 30).toBeLessThanOrEqual(17 * 60);
      expect(minutes % 30).toBe(0);
    }
  });

  it('leaves the hours to an imported calendar policy', async () => {
    const { booking } = await session({ allowSlots: async (slots) => [...slots] });
    const offered = await booking.refreshOffers(AbortSignal.timeout(5_000), 500);
    expect(offered.some(({ slot }) => local(slot.start).minutes < 9 * 60)).toBe(true);
  });

  it('stays in a meeting after a time is held, asks what else there is, and does not hold it twice', async () => {
    const { booking, store } = await session({ inMeeting: true });
    const [first] = await booking.refreshOffers(AbortSignal.timeout(5_000));
    const answer = await booking.onSelect(first!.optionId, state);
    expect(answer.end).toBe(false);
    expect(answer.say).toMatch(/^I have requested .+, Central Time\. .+ Is there anything else I can help with\?$/);
    expect(booking.contextParts()).toEqual([]);
    await booking.onSelect(first!.optionId, state);
    expect(await store.list()).toHaveLength(1);
  });

  it('takes a further booking for somebody else in the same meeting, and only when asked', async () => {
    const { booking, store } = await session({ inMeeting: true });
    const [first] = await booking.refreshOffers(AbortSignal.timeout(5_000));
    await booking.onSelect(first!.optionId, state);
    booking.heard('No, that is all, thank you.');
    expect(booking.contextParts()).toEqual([]);

    booking.heard("I'd also like to book something for my cousin's company.");
    const offers = booking.offered();
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.map(({ slot }) => slot.start)).not.toContain(first!.slot.start);
    expect(JSON.stringify(booking.contextParts())).toContain('further, separate booking');

    const other = { ...state, facts: { name: 'Riley Sample', email: 'riley@example.com' } };
    hearOffer(booking, offers[0]!);
    expect((await booking.onSelect(offers[0]!.optionId, other)).say).toContain('r i l e y at');
    booking.heard('Yes, that is right.');
    expect((await booking.onSelect(offers[0]!.optionId, other)).say).toMatch(/^I have requested/);
    const made = await store.list();
    expect(made.map(({ attendeeName }) => attendeeName).sort()).toEqual(['Alex Example', 'Riley Sample']);
    expect(made.map(({ attendeeEmail }) => attendeeEmail).sort()).toEqual(['alex@example.com', 'riley@example.com']);
  });

  it('stops after three', async () => {
    const { booking, store } = await session({ inMeeting: true });
    await booking.refreshOffers(AbortSignal.timeout(5_000));
    for (let i = 0; i < 4; i += 1) {
      const [next] = booking.offered();
      if (next) {
        hearOffer(booking, next);
        await booking.onSelect(next.optionId, state);
      }
      booking.heard('Please book another one.');
    }
    expect(await store.list()).toHaveLength(3);
    expect(booking.offered()).toEqual([]);
  });

  it('still ends a phone call once the time is held', async () => {
    const { booking } = await session();
    const [first] = await booking.refreshOffers(AbortSignal.timeout(5_000));
    expect((await booking.onSelect(first!.optionId, state)).end).toBe(true);
  });

  it('names a time zone as people do', () => {
    expect(spokenZone('America/Chicago')).toBe('Central Time');
    expect(spokenZone('Europe/Berlin')).not.toContain('/');
    expect(spokenZone('Etc/UTC')).toBe('UTC');
  });
});
