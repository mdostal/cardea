// What the Gmail and IMAP searches of PANT-5010 share: how a header reads in one row, and the days of a query as times.

const LINE_MAX = 300;
/** A header as one short line: no control characters, at most 300 characters. */
export const rowLine = (value: string): string =>
  value
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
    .slice(0, LINE_MAX);

const DAY_MS = 24 * 60 * 60 * 1000;
/** The start of a YYYY-MM-DD day in UTC. */
export const dayStart = (day: string): Date => new Date(`${day}T00:00:00.000Z`);
/** The start of the day after a YYYY-MM-DD day in UTC: `before` includes its own day. */
export const dayAfter = (day: string): Date => new Date(dayStart(day).getTime() + DAY_MS);
