// The times a list of conversations can be narrowed to (s34, PANT-3817), in this browser's own time zone: a day begins
// at its midnight. The service gets two moments, from and before.

export const PERIODS = [
  { value: 'any', label: 'Any time' },
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'week', label: 'Last 7 days' },
  { value: 'month', label: 'Last 30 days' },
  { value: 'own', label: 'Own dates' },
] as const;
export type Period = (typeof PERIODS)[number]['value'];

export const periodOf = (value: string | null): Period => PERIODS.find((one) => one.value === value)?.value ?? 'any';

/** Midnight `days` from the day of `now`; the calendar counts, so a day of 23 or 25 hours is one day. */
const midnight = (now: Date, days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);

/** `2026-01-05` as its midnight here; undefined for anything that is no day. */
function dayOf(text: string | null): Date | undefined {
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text ?? '') ?? [];
  if (!year || !month || !day) return undefined;
  const date = new Date(Number(year), Number(month) - 1, Number(day));
  return date.getMonth() === Number(month) - 1 ? date : undefined;
}

export function boundsOf(
  period: Period,
  own: { from: string | null; to: string | null },
  now: Date,
): { since?: string; until?: string } {
  const between = (since?: Date, until?: Date) => ({
    ...(since ? { since: since.toISOString() } : {}),
    ...(until ? { until: until.toISOString() } : {}),
  });
  switch (period) {
    case 'today':
      return between(midnight(now, 0));
    case 'yesterday':
      return between(midnight(now, -1), midnight(now, 0));
    case 'week':
      return between(midnight(now, -6));
    case 'month':
      return between(midnight(now, -29));
    case 'own': {
      const last = dayOf(own.to);
      // The last day counts whole.
      return between(dayOf(own.from), last && midnight(last, 1));
    }
    default:
      return {};
  }
}
