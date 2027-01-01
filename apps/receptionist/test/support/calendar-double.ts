// A calendar in memory (j3-invite-auto-join): a test writes its events and says how the next reads go.
// It can only be read, as a real one. Placeholder names, example domains and invented meeting links.
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import {
  type CalendarErrorReason,
  type CalendarEvent,
  CalendarReadError,
  type CalendarReader,
  type CalendarWindow,
} from '../../src/contracts/calendar.js';

export const CALENDAR_DOUBLE = 'calendar.test-double';
export const DESK = 'desk@example.com';
export const HOST = 'host@example.com';
export const STRANGER = 'stranger@example.net';
export const WAY_IN = 'https://example.zoom.us/j/00000000000?pwd=MARKER-LINK-7f3a';
export const OTHER_WAY_IN = 'https://example.zoom.us/j/11111111111?pwd=MARKER-LINK-9c1d';

const MINUTE = 60_000;

/** An invitation to the receptionist that starts at `start` (ms) and lasts half an hour. */
export function invite(start: number, change: Partial<CalendarEvent> & { link?: string } = {}): CalendarEvent {
  const { link = WAY_IN, ...rest } = change;
  const time = new Date(start).toISOString();
  return {
    uid: 'event-0001@example.com',
    originalStart: time,
    start: time,
    end: new Date(start + 30 * MINUTE).toISOString(),
    status: 'confirmed',
    sequence: 0,
    organiser: { address: HOST },
    attendees: [{ address: DESK }],
    text: { summary: 'Example planning', description: '', location: link },
    ...rest,
  };
}

/** The same occurrence with another start. */
export const moved = (event: CalendarEvent, start: number): CalendarEvent => ({
  ...event,
  sequence: event.sequence + 1,
  start: new Date(start).toISOString(),
  end: new Date(start + 30 * MINUTE).toISOString(),
});

/** One of the operator's own calendars (PANT-3758). */
export interface OwnCalendar {
  name: string;
  events: CalendarEvent[];
  /** The account owns it, so it says what the operator answered (PANT-4248). */
  owned?: true;
  /** The uids of events that are one of a series. */
  series?: string[];
  /** Set: it cannot be read. */
  failure?: CalendarErrorReason;
}

export interface CalendarDouble {
  events: CalendarEvent[];
  complete: boolean;
  /** Set: every read fails for this reason. */
  failure: CalendarErrorReason | undefined;
  /** Set: a read stays open until it is told to stop. */
  stuck: boolean;
  /** The windows asked for, oldest first. */
  readonly reads: CalendarWindow[];
  /** Reads that were told to stop. */
  aborted: number;
  readonly reader: CalendarReader;
  readonly adapter: AdapterDescriptor<string>;
}

/** `own` are further calendars of the account by id; without them the calendar offers none, like most adapters. */
export function calendarDouble(events: CalendarEvent[] = [], own?: Map<string, OwnCalendar>): CalendarDouble {
  const inWindow = (all: CalendarEvent[], window: CalendarWindow) =>
    structuredClone(all.filter((event) => event.end > window.from && event.start < window.to));
  const further = own && {
    others: {
      list: async () => [...own].map(([id, { name, owned }]) => ({ id, name, ...(owned ? { owned } : {}) })),
      async read(id: string, window: CalendarWindow) {
        const calendar = own.get(id);
        if (calendar === undefined) throw new CalendarReadError('provider_error');
        if (calendar.failure !== undefined) throw new CalendarReadError(calendar.failure);
        const events = inWindow(calendar.events, window).map((event) => ({
          event,
          series: calendar.series?.includes(event.uid) === true,
        }));
        return { events, complete: true };
      },
    },
    async busy(window: CalendarWindow, _signal: AbortSignal, options?: { calendars?: readonly string[] }) {
      const asked = (options?.calendars ?? []).map((id) => own.get(id));
      const events = asked.flatMap((calendar) => inWindow(calendar?.events ?? [], window));
      return {
        intervals: events.map(({ start, end }) => ({ start, end })),
        complete: asked.every((calendar) => calendar !== undefined && calendar.failure === undefined),
      };
    },
  };
  const double: Omit<CalendarDouble, 'adapter'> = {
    events,
    complete: true,
    failure: undefined,
    stuck: false,
    reads: [],
    aborted: 0,
    reader: Object.freeze({
      ...further,
      async list(window: CalendarWindow, signal: AbortSignal) {
        double.reads.push(window);
        if (double.stuck) {
          await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
          double.aborted += 1;
          throw new CalendarReadError('aborted');
        }
        if (double.failure !== undefined) throw new CalendarReadError(double.failure);
        const events = double.events.filter((event) => event.end > window.from && event.start < window.to);
        return { events: structuredClone(events), complete: double.complete, skipped: double.complete ? 0 : 1 };
      },
    }),
  };
  return Object.assign(double, {
    adapter: {
      descriptorVersion: 1,
      id: CALENDAR_DOUBLE,
      capability: 'calendar',
      title: 'Test calendar',
      summary: 'Holds invented events.',
      firstParty: true,
      settingsVersion: 1,
      settingsSchema: z.strictObject({}),
      secrets: [],
      wizardSteps: [{ id: 'test-calendar', title: 'Test calendar', fields: [] }],
      doctor: async () => [{ level: 'ok', message: `${CALENDAR_DOUBLE} is ready` }],
      create: async () => double.reader,
    } as AdapterDescriptor<string>,
  });
}
