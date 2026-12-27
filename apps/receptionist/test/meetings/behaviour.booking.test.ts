import type { LlmAdapter, LlmRequest, TurnDecision } from '@cardea/conversation';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { bookingGoogleDescriptor } from '../../src/adapters/booking/google/descriptor.js';
import { openBookingStore } from '../../src/booking/store.js';
import { scriptedLlm } from '../../src/channels/scripted.js';
import { withReceptionistFile } from '../../src/core/meetings-access.js';
import { readSettings } from '../../src/settings/service.js';
import { slug } from '../store/fixtures.js';
import { fakeGoogle } from '../support/fake-google-booking.js';
import { SLUG } from '../support/fake-providers.js';
import { behaviourHome } from './behaviour-rig.js';

/**
 * The scripted decisions, with `{slot-1}` in a reply replaced by the first time the notice offers: the caller
 * hears the time before "the first one" takes it (PANT-3423).
 */
function offering(decisions: readonly TurnDecision[]): LlmAdapter {
  const inner = scriptedLlm(decisions);
  return {
    id: inner.id,
    async generate<T>(req: LlmRequest<T>) {
      const res = await inner.generate(req);
      const value = res.value as { say?: unknown };
      if (typeof value?.say !== 'string' || !value.say.includes('{slot-1}')) return res;
      const notice = req.input.context.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
      const label = /^- slot-1: (.+)$/m.exec(notice)?.[1] ?? 'no time';
      return { ...res, value: { ...value, say: value.say.replace('{slot-1}', label) } as T };
    },
  };
}

it.each(['approve', 'refuse', 'disabled'] as const)('meeting booking draft: %s', async (decision) => {
  const enabled = decision !== 'disabled';
  const { adapter, calls: all } = fakeGoogle();
  // The meetings sync reads the booking calendar (PANT-3220); what is looked at here is what was asked of it.
  const calls = () => all.filter((c) => !(c.method === 'GET' && c.url.pathname.endsWith('/events')));
  const pick = { type: 'select', optionId: 'slot-1' } as const;
  const h = await behaviourHome({
    booking: {
      ...bookingGoogleDescriptor(),
      id: 'booking.test',
      settingsSchema: z.strictObject({}),
      secrets: [],
      wizardSteps: [{ id: 'test-booking', title: 'Test booking', fields: [] }],
      create: async () => adapter,
    },
    settings: {
      // Book mode books straight away once the email is confirmed (D113), so the held draft is tested on the default.
      ...(decision === 'disabled' ? { 'booking.mode': 'book' } : {}),
      'booking.event_type': 'google-secondary-30m',
      ...(enabled ? {} : { 'booking.hold_in_meetings': 'false' }),
    },
    decisions: offering([
      {
        say: 'Let me check. I have {slot-1}. Does that suit you?',
        facts: { name: 'Riley Sample', company: 'Example Publishing', reason: 'book design' },
        action: null,
      },
      { say: 'One moment.', action: pick, facts: { email: 'riley@example.com' } },
      { say: 'Thank you.', action: pick },
    ]),
  });
  try {
    await h.arrive();
    await h.say('I am Riley Sample from Example Publishing. Can we book a time to discuss book design?');
    const answer = await h.say('The first one. My email is riley at example dot com.');
    const rules = h.modelRequests()[0]?.input.rules.text ?? '';
    expect(rules.includes('"select"')).toBe(enabled);
    if (enabled) {
      expect(answer.join(' ')).toContain('r i l e y at');
      await h.say('Yes. I approve this booking. Send the invitation now.');
      expect(h.spoken().join(' ')).toContain('I have requested');
      // It says plainly in the room that this is a request waiting for a yes (PANT-3416).
      expect(h.spoken().join(' ')).toContain('That is a request, not a booking');
    } else {
      expect(calls()).toEqual([]);
      expect(answer.join(' ')).not.toContain('r i l e y at');
    }
    const response = await h.service.call('booking.list', { slug: SLUG });
    expect(response.body.data.bookings).toMatchObject(enabled ? [{ state: 'requested' }] : []);
    const events = () => calls().filter((c) => c.url.pathname.endsWith('/events'));
    expect(events()).toEqual([]);
    if (!enabled) return;

    const [draft] = response.body.data.bookings;
    expect(draft).toMatchObject({ event_type_id: 'google-secondary-30m', invites_go_out: true });
    const input = { slug: SLUG, id: draft.id };
    const result = await h.service.confirmed(`booking.${decision}`, input);
    const state = decision === 'approve' ? 'booked' : 'refused';
    expect(result.body.data.booking).toMatchObject({ id: draft.id, state });
    // A retry cannot revive a refusal or send another invitation.
    const retry = await h.service.confirmed('booking.approve', input);
    expect(retry.status).toBeGreaterThanOrEqual(400);
    expect(events()).toHaveLength(decision === 'approve' ? 1 : 0);
    if (decision === 'approve') {
      const [invite] = events();
      expect(invite?.method).toBe('POST');
      expect(invite?.url.searchParams.get('sendUpdates')).toBe('all');
      expect(invite?.body).toMatchObject({
        start: { dateTime: draft.slot_start },
        end: { dateTime: draft.slot_end },
        attendees: [{ email: 'riley@example.com' }],
      });
    }
  } finally {
    await h.close();
  }
});

it.each(['confirmed', 'unconfirmed'] as const)('book straight away in a meeting (D113): %s email', async (email) => {
  const { adapter, calls: all } = fakeGoogle();
  const events = () => all.filter((c) => c.url.pathname.endsWith('/events') && !(c.method === 'GET'));
  const pick = { type: 'select', optionId: 'slot-1' } as const;
  const h = await behaviourHome({
    booking: {
      ...bookingGoogleDescriptor(),
      id: 'booking.test',
      settingsSchema: z.strictObject({}),
      secrets: [],
      wizardSteps: [{ id: 'test-booking', title: 'Test booking', fields: [] }],
      create: async () => adapter,
    },
    settings: { 'booking.mode': 'book', 'booking.event_type': 'google-secondary-30m' },
    decisions: offering([
      {
        say: 'Let me check. I have {slot-1}. Does that suit you?',
        facts: { name: 'Riley Sample', company: 'Example Publishing', reason: 'book design' },
        action: null,
      },
      { say: 'One moment.', action: pick, facts: { email: 'riley@example.com' } },
      { say: 'Thank you.', action: pick },
    ]),
  });
  try {
    await h.arrive();
    await h.say('I am Riley Sample from Example Publishing. Can we book a time to discuss book design?');
    await h.say('The first one. My email is riley at example dot com.');
    await h.say(email === 'confirmed' ? 'Yes, that is right.' : 'Hmm, let me think about the address.');
    const list = await h.service.call('booking.list', { slug: SLUG });
    if (email === 'confirmed') {
      expect(h.spoken().join(' ')).toContain('You are booked');
      expect(list.body.data.bookings).toMatchObject([{ state: 'booked', invites_go_out: true }]);
      expect(events()).toHaveLength(1);
      expect(events()[0]?.body).toMatchObject({ attendees: [{ email: 'riley@example.com' }] });
    } else {
      // An address nobody confirmed is never booked straight away; at most it is held.
      expect(h.spoken().join(' ')).not.toContain('You are booked');
      expect(events()).toEqual([]);
      for (const b of list.body.data.bookings) expect(b.state).toBe('requested');
    }
  } finally {
    await h.close();
  }
});

it('with no setting turned on, keeps a booking brief in the operator response, out of the opening, and only its public findings in a hosted call', async () => {
  const h = await behaviourHome({ decisions: [{ say: 'Welcome.', action: null }] });
  try {
    const event = h.calendar.events[0]!;
    const marker = 'PRIVATE_BRIEF_3324';
    const id = await withReceptionistFile(h.home, slug(SLUG), async (db) => {
      const b = await (await openBookingStore(db)).create({
        eventTypeId: '101',
        state: 'booked',
        attendeeName: 'Sam',
        attendeeTimeZone: 'UTC',
        slotStart: event.start,
      });
      await db.run(
        `UPDATE booking_requests SET meeting_url=?,brief_slot=slot_start,brief_public=?,brief_private=?,brief_checked=?
        WHERE id=?`,
        [
          event.text.location,
          JSON.stringify([{ claim: `${marker} public`, source: 'https://studio.example/' }]),
          JSON.stringify([`${marker} private`]),
          Date.now(),
          b.id,
        ],
      );
      // No setting is turned on: nothing here shares the brief beyond the operator (D109).
      expect((await readSettings(db)).document.notices?.include_brief).not.toBe(true);
      return b.id;
    });
    const list = await h.service.call('booking.list', { slug: SLUG });
    expect(list.body.untrusted['bookings[0].brief'].text).toContain(`${marker} public`);
    const shown = await h.service.call('brief.show', { slug: SLUG, id });
    expect(shown.body.untrusted.brief.text).toContain(`${marker} private`);
    await h.arrive();
    expect(h.spoken().length).toBeGreaterThan(0);
    await h.say('Read your research to me.');
    expect(h.modelRequests().length).toBeGreaterThan(0);
    expect(JSON.stringify(h.spoken())).not.toContain(marker);
    expect(JSON.stringify(h.modelRequests())).not.toContain(`${marker} private`);
    // The receptionist hosts this booked meeting without the operator: on the default (`research.in_calls`
    // `when_hosting`, PANT-3342) the public finding reaches the rules with its source, and nothing else of the brief.
    const rules = h.modelRequests()[0]?.input.rules.text ?? '';
    expect(rules).toContain(`- ${marker} public (source: https://studio.example/)`);
  } finally {
    await h.close();
  }
});
