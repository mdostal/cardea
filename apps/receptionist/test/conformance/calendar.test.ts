// J3.18: the calendar conformance suite runs against every subject file under `calendar-readers/`.
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as vitest from 'vitest';
import { describe, expect, it } from 'vitest';
import { CALENDAR_CALDAV_ID } from '../../src/adapters/calendar/caldav/index.js';
import { CALENDAR_GOOGLE_ID } from '../../src/adapters/calendar/google/index.js';
import { CALENDAR_ICS_FEED_ID } from '../../src/adapters/calendar/ics-feed/index.js';
import { type CalendarReaderSubjectFile, calendarConformance } from './calendar.suite.js';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'calendar-readers');
const SUBJECTS: CalendarReaderSubjectFile[] = [];
for (const file of readdirSync(dir)
  .filter((name) => name.endsWith('.ts'))
  .sort()) {
  const loaded = (await import(join(dir, file))) as { subject: CalendarReaderSubjectFile };
  SUBJECTS.push(loaded.subject);
}

for (const subject of SUBJECTS) calendarConformance(subject, vitest);

async function runSuite(subject: CalendarReaderSubjectFile): Promise<{ failed: string[] }> {
  const tests: { name: string; fn: () => unknown }[] = [];
  calendarConformance(subject, {
    describe: (_name, fn) => fn(),
    it: (name, fn) => void tests.push({ name, fn }),
    expect: vitest.expect,
  });
  const failed: string[] = [];
  for (const test of tests) {
    try {
      await test.fn();
    } catch {
      failed.push(test.name);
    }
  }
  return { failed };
}

describe('calendar reader conformance (J3.18, J3.52, J3.59)', () => {
  it('feed adapter passes the suite', async () => {
    const feedSubject = SUBJECTS.find((s) => s.id === CALENDAR_ICS_FEED_ID);
    expect(feedSubject).toBeDefined();
    const { failed } = await runSuite(feedSubject as CalendarReaderSubjectFile);
    expect(failed).toEqual([]);
  });

  it('CalDAV adapter passes the suite', async () => {
    const caldav = SUBJECTS.find((s) => s.id === CALENDAR_CALDAV_ID);
    expect(caldav).toBeDefined();
    const { failed } = await runSuite(caldav as CalendarReaderSubjectFile);
    expect(failed).toEqual([]);
  });

  it('Google adapter passes the suite', async () => {
    const google = SUBJECTS.find((s) => s.id === CALENDAR_GOOGLE_ID);
    expect(google).toBeDefined();
    const { failed } = await runSuite(google as CalendarReaderSubjectFile);
    expect(failed).toEqual([]);
  });
});
