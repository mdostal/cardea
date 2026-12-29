// An answer of `insights.show` for the tests of Insights: given counts, the rest 0. Invented receptionists only.
import type { InsightFigures, Insights } from '../../src/api/operations';

export function figures(some: Partial<InsightFigures> = {}): InsightFigures {
  return {
    conversations: 0,
    calls: 0,
    answered: 0,
    missed: 0,
    withheld: 0,
    put_through: 0,
    reached: 0,
    hung_up: 0,
    messages: 0,
    unread: 0,
    meetings: 0,
    typed: 0,
    booked: 0,
    follow_ups: 0,
    follow_ups_late: 0,
    scored: 0,
    rated_good: 0,
    rated_needs_work: 0,
    people: 0,
    talked_seconds: 0,
    score: null,
    ...some,
  };
}

export const insights = (some: Partial<Insights> = {}): Insights => ({
  period: {
    since: '2026-01-01T00:00:00.000Z',
    until: '2026-01-02T12:00:00.000Z',
    time_zone: 'UTC',
    first_at: '2025-11-01T10:00:00.000Z',
  },
  before: { since: '2025-12-30T00:00:00.000Z', until: '2025-12-31T12:00:00.000Z' },
  receptionists: [],
  total: { figures: figures(), before: figures() },
  over_time: { step: 'day', parts: [] },
  by_hour: Array.from({ length: 12 }, (_, n) => ({ from_hour: n * 2, to_hour: n * 2 + 2, answered: 0, missed: 0 })),
  min_scored: 20,
  not_counted: [
    'mail',
    'linkedin',
    'bookings_elsewhere',
    'meetings_not_joined',
    'callback_time',
    'came_back',
    'worth',
    'phone_tests',
  ],
  not_read: [],
  ...some,
});
