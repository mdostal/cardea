// Conformance subject for `calendar.google` (J3.59).
import { CALENDAR_GOOGLE_ID } from '../../../src/adapters/calendar/google/index.js';
import { googleReader } from '../../adapters/calendar/google-rig.js';
import { fakeGoogle, googleEvent } from '../../support/fake-google-calendar.js';
import type { CalendarReaderSubjectFile } from '../calendar.suite.js';

export const subject: CalendarReaderSubjectFile = {
  id: CALENDAR_GOOGLE_ID,
  async create() {
    const insideUid = 'evt-inside-001@example.com';
    const outsideUid = 'evt-outside-002@example.com';
    const google = await fakeGoogle([
      googleEvent(insideUid, '2026-12-15T10:00:00Z'),
      googleEvent(outsideUid, '2026-12-30T10:00:00Z'),
    ]);
    return {
      reader: googleReader(google),
      fixture: {
        window: { from: '2026-12-14T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z' },
        insideUid,
        outsideUid,
      },
      dispose: () => google.close(),
    };
  },
};
