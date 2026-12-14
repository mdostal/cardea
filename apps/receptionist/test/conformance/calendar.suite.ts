// Calendar reader conformance suite (j3-calendar-contract-ics, plan section 4.5, J3.18).
//
// Every calendar adapter (`calendar.ics-feed`, `calendar.caldav`, `calendar.google`) adds one
// subject file under `test/conformance/calendar-readers/` and passes this suite unchanged.
import {
  type CalendarReader,
  CalendarListResultSchema,
  findCalendarWriteMethod,
} from '../../src/contracts/calendar.js';

export interface CalendarConformanceFixture {
  /** Window to query. */
  window: { from: string; to: string };
  /** UID expected inside the window. */
  insideUid: string;
  /** UID expected outside the window (must not be returned). */
  outsideUid: string;
}

export interface CalendarReaderSubjectInstance {
  reader: CalendarReader;
  fixture: CalendarConformanceFixture;
  dispose(): Promise<void>;
}

export interface CalendarReaderSubjectFile {
  id: string;
  create(): Promise<CalendarReaderSubjectInstance>;
}

export interface SuiteRunner {
  describe(name: string, fn: () => void): void;
  it(name: string, fn: () => Promise<void> | void): void;
  expect: typeof import('vitest').expect;
}

export const CALENDAR_CASES = Object.freeze({
  readOnly: 'exposes no write method',
  windowAndSchema: 'returns events inside the window matching the strict schema and excludes outside events',
  aborted: 'honours an aborted signal',
});

export function calendarConformance(subject: CalendarReaderSubjectFile, runner: SuiteRunner): void {
  runner.describe(`calendar conformance: ${subject.id}`, () => {
    runner.it(CALENDAR_CASES.readOnly, async () => {
      const instance = await subject.create();
      try {
        runner.expect(typeof instance.reader.list).toBe('function');
        runner.expect(findCalendarWriteMethod(instance.reader)).toBeUndefined();
      } finally {
        await instance.dispose();
      }
    });

    runner.it(CALENDAR_CASES.windowAndSchema, async () => {
      const instance = await subject.create();
      try {
        const result = await instance.reader.list(instance.fixture.window, AbortSignal.timeout(5_000));
        const parsed = CalendarListResultSchema.parse(result);
        runner.expect(parsed.complete).toBe(true);
        runner.expect(parsed.skipped).toBe(0);
        const uids = parsed.events.map((e) => e.uid);
        runner.expect(uids).toContain(instance.fixture.insideUid);
        runner.expect(uids).not.toContain(instance.fixture.outsideUid);
        const inside = parsed.events.find((e) => e.uid === instance.fixture.insideUid);
        runner.expect(inside).toBeDefined();
        runner.expect(inside?.originalStart).toBeTruthy();
        runner.expect(inside?.start).toBeTruthy();
        runner.expect(inside?.end).toBeTruthy();
        runner.expect(inside?.text.summary).toBeTruthy();
      } finally {
        await instance.dispose();
      }
    });

    runner.it(CALENDAR_CASES.aborted, async () => {
      const instance = await subject.create();
      try {
        const controller = new AbortController();
        controller.abort();
        await runner.expect(instance.reader.list(instance.fixture.window, controller.signal)).rejects.toThrow();
      } finally {
        await instance.dispose();
      }
    });
  });
}
