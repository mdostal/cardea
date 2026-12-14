// Conformance subject for `calendar.calendly` (D4.7).
import { CALENDAR_CALENDLY_ID } from '../../../src/adapters/calendar/calendly/index.js';
import { calendlyReader } from '../../adapters/calendar/calendly-rig.js';
import { calendlyEvent, fakeCalendly } from '../../support/fake-calendly-calendar.js';
import type { CalendarReaderSubjectFile } from '../calendar.suite.js';

export const subject: CalendarReaderSubjectFile = {
  id: CALENDAR_CALENDLY_ID,
  async create() {
    const insideUid = 'evt-calendly-inside-001';
    const outsideUid = 'evt-calendly-outside-002';
    const calendly = fakeCalendly(
      [
        calendlyEvent(insideUid, '2026-12-15T10:00:00Z'),
        calendlyEvent(outsideUid, '2026-12-30T10:00:00Z'),
      ],
      {
        [insideUid]: [{ email: 'guest@example.com', name: 'Guest Example' }],
      },
    );
    return {
      reader: calendlyReader(calendly),
      fixture: {
        window: { from: '2026-12-14T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z' },
        insideUid,
        outsideUid,
      },
      dispose: () => calendly.close(),
    };
  },
};
