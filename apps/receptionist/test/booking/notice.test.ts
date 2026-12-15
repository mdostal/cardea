import { expect, it } from 'vitest';
import { createBookingSession } from '../../src/booking/index.js';
import { createNoticeDispatcher, NOTICE_SUMMARY_MAX } from '../../src/channels/notices.js';
import { TEXT_LINES } from '../../src/channels/text/lines.js';
import { BookingError } from '../../src/contracts/booking.js';
import { bookingNoticeFindings } from '../../src/core/channels-services.js';
import { createEventBus } from '../../src/events/index.js';
import { bookingOf } from '../../src/settings/schema.js';
import { channelsHome } from '../channels/harness.js';
import { textRig } from '../channels/text/rig.js';
import { onCleanup } from '../store/fixtures.js';
import { bookingDb } from '../support/booking-store.js';
import { calcomBookingAdapter, fakeCalcomBooking } from '../support/fake-calcom-booking.js';
import { fakeClock } from '../support/record-events.js';

const slot = '2026-12-15T10:00:00.000Z';
const now = '2026-12-14T10:00:00.000Z';

async function hold(includeSummary = false, name = 'Alex Example', rejected = false) {
  const r = await textRig({ audience: 'operator_only' });
  onCleanup(() => r.close());
  const dispatcher = createNoticeDispatcher({
    bus: createEventBus({ clock: fakeClock() }),
    channelsOf: (slug) =>
      slug === r.slug
        ? { running: (audience) => (audience === r.audience.now ? [{ id: 'channel.test', instance: r.channel }] : []) }
        : undefined,
    includeSummary: async () => includeSummary,
    operatorUrl: () => 'http://127.0.0.1:4100/',
    warn: () => {},
  });
  onCleanup(() => dispatcher.close());
  const server = await fakeCalcomBooking([slot]);
  onCleanup(() => server.close());
  const { db, store } = await bookingDb();
  onCleanup(async () => db.close());
  const adapter = { ...calcomBookingAdapter(server) };
  if (rejected)
    adapter.book = async () => {
      throw new BookingError('invalid_request');
    };
  const session = createBookingSession({
    adapter,
    store,
    settings: { ...bookingOf({}), mode: rejected ? 'book' : 'hold', event_type: '101' },
    contact: { contactId: '+12025550123', assurance: 'carrier_attested' },
    now: () => Date.parse(now),
    onRequested: (request) => dispatcher.bookingRequested(r.slug, request),
  });
  const [choice] = await session.refreshOffers(AbortSignal.timeout(5000));
  if (!choice) throw new Error('expected an offer');
  const state = {
    turns: 1,
    history: [],
    facts: { name, email: 'alex@example.com', reason: 'private reason' },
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
  await session.onSelect(choice.optionId, state);
  expect(r.platform.notices).toEqual([]);
  session.heard('Yes');
  expect((await session.onSelect(choice.optionId, state)).say).toContain('I have requested');
  await dispatcher.settled();
  const requests = await store.list();
  expect(requests).toHaveLength(1);
  expect(requests[0]?.state).toBe('requested');
  if (!requests[0]) throw new Error('expected a request');
  return { r, store, request: requests[0], server };
}

it('S6.01 sends one slot and request link without caller text after confirmation', async () => {
  const { r, request } = await hold();
  expect(r.platform.notices).toEqual([
    `Booking requested at ${now}.\nSlot: ${slot}\nhttp://127.0.0.1:4100/ui/meetings#${r.slug}/${request.id}`,
  ]);
});

it('S6.02 opts in to a single plain line of name and email', async () => {
  const { r } = await hold(true, 'Alex\nExample');
  expect(r.platform.notices[0]?.split('\n').slice(3)).toEqual(['Caller: Alex Example alex@example.com']);
});

it('S6.02 caps the combined caller text in code points', async () => {
  const { r } = await hold(true, 'A'.repeat(600));
  expect(r.platform.notices[0]?.split('\n').at(-1)).toBe(`Caller: ${'A'.repeat(NOTICE_SUMMARY_MAX - 1)}…`);
});

it('S6.03 a reply of approve on the operator channel leaves the request alone', async () => {
  const { r, store, request, server } = await hold();
  expect(r.platform.notices).toHaveLength(1);
  await r.post({ thread: 'operator', from: 'U0EXAMPLE', text: 'approve' });
  expect(r.texts()).toEqual([TEXT_LINES.operatorOnly]);
  expect(await store.list()).toEqual([request]);
  expect(server.state.bookings.size).toBe(0);
});

it('doctor warns when the only running operator channel lacks notify', async () => {
  const h = await channelsHome([]);
  onCleanup(() => h.close());
  expect((await h.run(['settings', 'set', 'studio', 'booking.event_type', '101'], h.person)).code).toBe(0);
  const rows = [{ slug: 'studio', channels: [{ adapter: 'channel.test', state: 'running' as const }] }];
  expect(await bookingNoticeFindings(h.home, rows)).toContainEqual(
    expect.objectContaining({ level: 'warn', message: expect.stringContaining('held bookings will wait unseen') }),
  );
  expect((await h.run(['settings', 'set', 'studio', 'booking.mode', 'off'], h.person)).code).toBe(0);
  expect(await bookingNoticeFindings(h.home, [])).toEqual([]);
});

it('notifies once when automatic booking is refused and the request becomes held', async () => {
  const { r, request } = await hold(false, 'Alex Example', true);
  expect(r.platform.notices).toHaveLength(1);
  expect(r.platform.notices[0]).toContain(request.id);
});
