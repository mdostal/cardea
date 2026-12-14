// `calendar.caldav`: reads one calendar of a CalDAV account, live (j3-calendar-caldav, J3.52–J3.57).
//
// `list` asks the server for the chosen calendar and the window only, reads each entry with the feed
// adapter's parser, and returns the whole window. `calendars` is for setup, which asks a person which
// calendar to read. Nothing here writes to a calendar.
import type { Secret } from '@cardea/conversation';
import {
  type CalendarDirectory,
  type CalendarEvent,
  type CalendarListResult,
  CalendarReadError,
  type CalendarReader,
} from '../../../contracts/calendar.js';
import { parseIcsEvents } from '../ics-feed/index.js';
import { type CaldavAccount, type CaldavLimits, listCaldavCalendars, readCaldavCalendar } from './client.js';
import { type CaldavSettings, parseServerUrl } from './settings.js';

export interface CaldavReaderOptions extends CaldavLimits {
  settings: CaldavSettings;
  username(): Promise<Secret | undefined>;
  password(): Promise<Secret | undefined>;
  /** The address of the chosen calendar. It usually holds the user name. */
  calendar(): Promise<Secret | undefined>;
}

export function createCaldavReader(options: CaldavReaderOptions): CalendarReader & CalendarDirectory {
  const { settings, timeoutMs, maxBytes, fetchImpl } = options;
  const limits: CaldavLimits = { timeoutMs, maxBytes, fetchImpl };

  const account = async (signal: AbortSignal): Promise<CaldavAccount> => {
    if (signal.aborted) throw new CalendarReadError('aborted');
    const server = parseServerUrl(settings);
    const [username, password] = await Promise.all([options.username(), options.password()]);
    if (username === undefined || password === undefined) throw new CalendarReadError('missing_secret');
    return { server, username, password };
  };

  return Object.freeze({
    async calendars(signal: AbortSignal) {
      return listCaldavCalendars(await account(signal), limits, signal);
    },

    async list(window, signal): Promise<CalendarListResult> {
      const asked = await account(signal);
      const chosen = (await options.calendar())?.reveal();
      if (!chosen) throw new CalendarReadError('missing_secret');
      let calendar: URL;
      try {
        calendar = new URL(chosen);
      } catch {
        throw new CalendarReadError('insecure_url');
      }
      const events: CalendarEvent[] = [];
      let skipped = 0;
      let complete = true;
      for (const entry of await readCaldavCalendar(asked, calendar, window, limits, signal)) {
        try {
          if (entry === undefined) throw new CalendarReadError('invalid_calendar');
          const read = parseIcsEvents(entry, { window, defaultTimeZone: settings.defaultTimeZone });
          events.push(...read.events);
          skipped += read.skipped;
          complete &&= read.complete;
        } catch (error) {
          // One entry that is no calendar does not hide the others; the read says it was not whole.
          if (!(error instanceof CalendarReadError)) throw error;
          skipped += 1;
          complete = false;
        }
      }
      return { events, complete, skipped };
    },
  } satisfies CalendarReader & CalendarDirectory);
}
