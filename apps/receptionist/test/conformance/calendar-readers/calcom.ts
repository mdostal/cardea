// Conformance subject for `calendar.calcom` (D4.1).
import { CALENDAR_CALCOM_ID } from '../../../src/adapters/calendar/calcom/index.js';
import { calcomBooking, calcomReader, fakeCalcom } from '../../support/fake-calcom-calendar.js';
import type { CalendarReaderSubjectFile } from '../calendar.suite.js';

export const subject: CalendarReaderSubjectFile = {
  id: CALENDAR_CALCOM_ID,
  async create() {
    const insideUid = 'evt-inside-001@example.com';
    const outsideUid = 'evt-outside-002@example.com';
    const calcom = await fakeCalcom([
      calcomBooking(insideUid, '2026-12-15T10:00:00Z'),
      calcomBooking(outsideUid, '2026-12-30T10:00:00Z'),
    ]);
    return {
      reader: calcomReader(calcom),
      fixture: {
        window: { from: '2026-12-14T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z' },
        insideUid,
        outsideUid,
      },
      dispose: () => calcom.close(),
    };
  },
};
