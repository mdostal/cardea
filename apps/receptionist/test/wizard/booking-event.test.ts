import { expect, it } from 'vitest';
import { bookingCalcomDescriptor } from '../../src/adapters/booking/calcom/descriptor.js';
import { calendarRig, SLUG } from './calendar-support.js';

it('picks a listed event by its label in settings, rechecks it before saving, and keeps the old selection on failure', async () => {
  let reads = 0;
  const descriptor = bookingCalcomDescriptor({
    fetchImpl: async () => {
      reads++;
      const other = { id: 42, title: 'Other', slug: 'other', lengthInMinutes: 15 };
      const intro = { id: 101, title: 'Intro', slug: 'intro', lengthInMinutes: 30 };
      return Response.json({ data: reads === 4 ? [other] : [other, intro] });
    },
  });
  const rig = await calendarRig([descriptor]);
  try {
    const choose = (zone: string) =>
      rig.atTerminal(['settings', 'wizard', SLUG, 'booking'], {
        'adapters.booking': 'booking.calcom',
        'booking.calcom.API_KEY': 'example-key',
        'booking.time_zone': zone,
        'booking.event_type': '2 · intro · 30 min',
      });
    const first = await choose('Europe/Paris');
    expect(first.code, first.err).toBe(0);
    const before = await rig.setup.settings(SLUG);
    expect(before.booking).toMatchObject({ event_type: '101', mode: 'hold', time_zone: 'Europe/Paris' });
    const second = await choose('Europe/London');
    expect(second.code).not.toBe(0);
    expect(second.err).toContain('booking.event_type');
    expect(await rig.setup.settings(SLUG)).toEqual(before);
  } finally {
    await rig.close();
  }
});
