import { expect, it } from 'vitest';
import { openBookingStore } from '../../../src/booking/store.js';
import { withReceptionistFile } from '../../../src/core/meetings-access.js';
import { slug } from '../../store/fixtures.js';
import { HOST, WAY_IN } from '../../support/calendar-double.js';
import { SLUG } from '../../support/fake-providers.js';
import { behaviourHome, talk } from '../behaviour-rig.js';

it.each(['when_hosting', 'always', 'off'])(
  'S19.50/51: %s gates only public findings on the live meeting path',
  async (mode) => {
    const h = await behaviourHome({
      invitation: { text: { summary: 'Agenda: Timeline, Budget, Staffing', description: '', location: WAY_IN } },
      settings: { 'meetings.operator_address': HOST, 'meetings.cover.mode': 'cover', 'research.in_calls': mode },
      decisions: [talk('Welcome.'), talk('What is the timeline?')],
    });
    try {
      const event = h.calendar.events[0];
      if (!event) throw new Error('Missing invitation');
      const posts: string[] = [];
      h.link.textExtras = () => ({
        sendChat: async (line) => {
          posts.push(line);
        },
      });

      await withReceptionistFile(h.home, slug(SLUG), async (db) => {
        const booking = await (await openBookingStore(db)).create({
          eventTypeId: '101',
          state: 'booked',
          attendeeName: 'Sam',
          attendeeTimeZone: 'UTC',
          slotStart: event.start,
        });
        await db.run(
          'UPDATE booking_requests SET meeting_url=?,brief_slot=slot_start,brief_public=?,brief_private=?,brief_checked=? WHERE id=?',
          [
            event.text.location,
            JSON.stringify([{ claim: 'Public windmills', source: 'https://studio.example/' }]),
            JSON.stringify(['INSIDE_CANARY']),
            Date.now(),
            booking.id,
          ],
        );
      });
      await h.arrive();
      h.media().people(2);
      await h.say('Example Studio, can you hear me?');
      expect(h.modelRequests()).toHaveLength(1);
      expect(h.modelRequests()[0]?.input.rules.text.includes('Public windmills')).toBe(false);
      await h.service.call('meetings.cover.reply', { slug: SLUG, id: await h.meetingId(), answer: 'start_now' });
      await h.quiet();
      expect(h.spoken().join(' ')).toContain('running late');
      await h.say('Where shall we start?');
      expect(h.modelRequests()).toHaveLength(2);

      expect(
        JSON.stringify([h.modelRequests()[1]?.input.rules.text, h.modelRequests()[1]?.input.context]).includes(
          'Public windmills',
        ),
      ).toBe(mode !== 'off');
      expect(
        JSON.stringify([
          h.modelRequests().map(({ input }) => [input.rules.text, input.context]),
          h.spoken(),
          posts,
          h.conversation,
        ]),
      ).not.toContain('INSIDE_CANARY');
    } finally {
      await h.close();
    }
  },
);
