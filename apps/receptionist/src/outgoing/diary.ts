// The calendars of the install for the check of dates before sending (s46-dates, D180). The running service has the
// connections and puts its reader in here, as with the mailboxes; any other process can only say that it has none. One
// read covers all calendars together and is bounded; one that does not answer is named, never taken for free.
import type { BusyInterval, CalendarWindow } from '../contracts/calendar.js';

/** How long all calendars together may take. */
export const DIARY_WAIT_MS = 10_000;
/** The longest stretch of days one read covers. */
export const DIARY_DAYS = 60;

export interface DiaryMeeting extends BusyInterval {
  /** The addresses on it, lower case. */
  readonly people: readonly string[];
}

/** What one calendar answered; without `busy` it did not. */
export interface DiaryPart {
  /** How the operator knows it: whose it is and by which adapter. */
  readonly name: string;
  readonly busy?: readonly BusyInterval[];
  readonly meetings?: readonly DiaryMeeting[];
}

/** Every calendar that is connected, each with its answer. */
export type DiaryRead = (window: CalendarWindow, signal: AbortSignal) => Promise<readonly DiaryPart[]>;

export interface Diary {
  readonly connected: number;
  readonly failed: readonly string[];
  readonly busy: readonly BusyInterval[];
  readonly meetings: readonly DiaryMeeting[];
}

const served = new Map<string, DiaryRead>();

/** Lets the check read these calendars until the returned function is called. */
export function serveDiary(home: string, read: DiaryRead): () => void {
  served.set(home, read);
  return () => {
    if (served.get(home) === read) served.delete(home);
  };
}

/** One look at all calendars. Undefined when this process has no connection to any. */
export async function readDiary(
  home: string,
  window: CalendarWindow,
  { waitMs = DIARY_WAIT_MS, warn = () => {} }: { waitMs?: number; warn?(error: unknown, message: string): void } = {},
): Promise<Diary | undefined> {
  const read = served.get(home);
  if (read === undefined) return undefined;
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const parts = await Promise.race([
      read(window, stop.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('the calendars did not answer in time')), waitMs);
      }),
    ]);
    return {
      connected: parts.length,
      failed: parts.filter(({ busy }) => busy === undefined).map(({ name }) => name),
      busy: parts.flatMap(({ busy }) => busy ?? []),
      meetings: parts.flatMap(({ meetings }) => meetings ?? []),
    };
  } catch (error) {
    warn(error, 'the calendars could not be read before sending');
    return { connected: 1, failed: ['your calendar'], busy: [], meetings: [] };
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}
