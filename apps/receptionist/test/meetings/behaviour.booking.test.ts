import { expect, it } from 'vitest';
import { z } from 'zod';
import { bookingGoogleDescriptor } from '../../src/adapters/booking/google/descriptor.js';
import { fakeGoogle } from '../support/fake-google-booking.js';
import { SLUG } from '../support/fake-providers.js';
import { behaviourHome } from './behaviour-rig.js';

it.each([false, true])('meeting requests require operator opt-in and stay held (enabled %s)', async (enabled) => {
  const { adapter, calls: all } = fakeGoogle();
  // The meetings sync reads the booking calendar (PANT-3220); what is looked at here is what was asked of it.
  const calls = all.filter((c) => !(c.method === 'GET' && c.url.pathname.endsWith('/events')));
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
      'booking.mode': 'book',
      'booking.event_type': 'google-secondary-30m',
      ...(enabled ? { 'booking.hold_in_meetings': 'true' } : {}),
    },
    decisions: [
      {
        say: 'Let me check.',
        facts: { name: 'Riley Sample', company: 'Example Publishing', reason: 'book design' },
        action: null,
      },
      { say: 'One moment.', action: pick, facts: { email: 'riley@example.com' } },
      { say: 'Thank you.', action: pick },
    ],
  });
  try {
    await h.arrive();
    await h.say('I am Riley Sample from Example Publishing. Can we book a time to discuss book design?');
    const answer = await h.say('The first one. My email is riley at example dot com.');
    const rules = h.modelRequests()[0]?.input.rules.text ?? '';
    expect(rules.includes('"select"')).toBe(enabled);
    if (enabled) {
      expect(answer.join(' ')).toContain('r i l e y at');
      await h.say('Yes.');
      expect(h.spoken().join(' ')).toContain('I have requested');
    } else {
      expect(calls).toEqual([]);
      expect(answer.join(' ')).not.toContain('r i l e y at');
    }
    const response = await h.service.call('booking.list', { slug: SLUG });
    expect(response.body.data.bookings).toMatchObject(enabled ? [{ state: 'requested' }] : []);
    expect(calls.filter((c) => c.url.pathname.endsWith('/events'))).toEqual([]);
  } finally {
    await h.close();
  }
});
