// S13.5 (PANT-2938): a booking link Cardea sends goes through the leak guard too. A provider that hands back
// a static page of a higher tier than the recipient's (where a one-use link was asked for) never gets that
// page to them: the recipient's own tier page goes out in its place, and the refusal is reported.
import type { ConversationState } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { createBookingSession } from '../../src/booking/index.js';
import type { BookingLinkMessage } from '../../src/booking/link.js';
import { LINK_SENT, LINK_UNAVAILABLE } from '../../src/booking/link.js';
import type { BookingAdapter } from '../../src/contracts/booking.js';
import { createSessionPolicy, type PolicyRefusal } from '../../src/policy/index.js';
import { bookingDb } from '../support/booking-store.js';
import { calcomBookingAdapter, fakeCalcomBooking } from '../support/fake-calcom-booking.js';
import { examplePolicy, INSIDERS_LINK, OUTSIDERS_LINK } from './support.js';

const NOW = Date.parse('2026-12-14T10:00:00.000Z');
const CONTACT = { contactId: 'ct_dddddddddddddddddddddddd', assurance: 'claimed' } as const;
const STATE = { facts: { name: 'Sam Example' } } as unknown as ConversationState;

describe('S13.5 leak guard on a sent booking link', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (let close = closers.pop(); close !== undefined; close = closers.pop()) await close();
  });

  async function send(url: string, withPolicy: boolean) {
    const server = await fakeCalcomBooking(['2026-12-15T10:00:00.000Z']);
    closers.push(() => server.close());
    const { db, store } = await bookingDb();
    closers.push(async () => db.close());
    const adapter: BookingAdapter = {
      ...calcomBookingAdapter(server),
      link: async () => ({ url, oneUse: true }),
    };
    const sent: BookingLinkMessage[] = [];
    const refused: PolicyRefusal[] = [];
    const policy = createSessionPolicy({
      policy: examplePolicy(),
      decision: { tier: 'outsiders', verified: false, why: 'not_mail' },
      offerPage: false,
      onRefused: (refusal) => refused.push(refusal),
    });
    const session = createBookingSession({
      adapter,
      store,
      settings: { mode: 'book', event_type: '101', days_ahead: 14, daily_limit: 10, time_zone: 'UTC' },
      contact: CONTACT,
      now: () => NOW,
      confirmedEmail: 'sam@hireventure.example',
      linkSender: {
        async send(message) {
          sent.push(message);
        },
      },
      ...(withPolicy ? { guardLink: (link: string) => policy.guardText(link, 'booking_link') } : {}),
    });
    const said = await session.onSendLink(STATE);
    return { said, sent, refused };
  }

  it('sends the outsiders page in place of an insiders page, and reports it', async () => {
    const { said, sent, refused } = await send(INSIDERS_LINK, true);
    expect(said.say).toBe(LINK_SENT);
    expect(sent.map((m) => m.url)).toEqual([OUTSIDERS_LINK]);
    expect(refused).toEqual([
      { severity: 1, surface: 'booking_link', recipientTier: 'outsiders', linkTier: 'insiders', links: 1 },
    ]);
  });

  it('leaves a one-use link alone', async () => {
    const oneUse = 'https://cal.example.com/booking/one-use-7f3a';
    const { sent, refused } = await send(oneUse, true);
    expect(sent.map((m) => m.url)).toEqual([oneUse]);
    expect(refused).toEqual([]);
  });

  it('without a policy the link goes as the provider gave it', async () => {
    const { said, sent } = await send(INSIDERS_LINK, false);
    expect(said.say).not.toBe(LINK_UNAVAILABLE);
    expect(sent.map((m) => m.url)).toEqual([INSIDERS_LINK]);
  });
});
