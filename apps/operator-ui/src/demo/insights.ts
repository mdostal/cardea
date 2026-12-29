// The demo's answer for Insights (PANT-3892): the example calls of the visitor's receptionists, counted as the service
// counts them. The calls are of today, so the days before are empty and there is nothing to compare with.
import type { InsightFigures, Insights, OperationInput } from '../api/operations';
import { demoConversations } from './conversations';

const NOTHING: InsightFigures = {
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
};

export function demoInsights(
  now: () => number,
  input: OperationInput<'insights.show'>,
  receptionists: readonly string[],
): Insights {
  const { data } = demoConversations(now, input);
  const calls = data.conversations;
  const times = calls.map((call) => Date.parse(call.ended_at));
  const answered = calls.filter((call) => call.missed === null);
  const through = calls.filter((call) => call.missed === null && call.outcome.kind === 'forwarded');
  const count = {
    ...NOTHING,
    conversations: calls.length,
    calls: calls.length,
    answered: answered.length,
    missed: calls.length - answered.length,
    put_through: through.length,
    reached: through.filter(({ outcome }) => outcome.kind === 'forwarded' && outcome.reached === 'yes').length,
    messages: calls.filter((call) => call.message_id !== null).length,
    people: calls.length,
    talked_seconds: calls.reduce(
      (sum, call) => sum + Math.round((Date.parse(call.ended_at) - Date.parse(call.started_at)) / 1000),
      0,
    ),
  };
  const midnight = (at: number, days = 0) => {
    const day = new Date(at);
    return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days).getTime();
  };
  const within = (test: (at: number) => boolean) => {
    const own = calls.filter((_, i) => test(times[i] as number));
    const missed = own.filter((call) => call.missed !== null).length;
    return { answered: own.length - missed, missed };
  };
  const first = times.length === 0 ? null : Math.min(...times);
  const from = input.since ? Date.parse(input.since) : first === null ? null : midnight(first);
  const parts: Insights['over_time']['parts'] = [];
  for (let at = from; at !== null && at < now() && parts.length < 31; ) {
    const [since, until] = [at, Math.min(midnight(at, 1), now())];
    parts.push({
      since: new Date(since).toISOString(),
      until: new Date(until).toISOString(),
      ...within((time) => time >= since && time < until),
    });
    at = until;
  }
  const asked = input.slugs ?? receptionists;
  return {
    period: {
      since: input.since ?? null,
      until: new Date(now()).toISOString(),
      time_zone: input.time_zone ?? 'UTC',
      first_at: first === null ? null : new Date(first).toISOString(),
    },
    before: null,
    receptionists: asked.map((receptionist) => ({
      receptionist,
      figures: calls.some((call) => call.receptionist === receptionist) ? count : NOTHING,
      before: null,
    })),
    total: { figures: count, before: null },
    over_time: { step: 'day', parts },
    by_hour: Array.from({ length: 12 }, (_, n) => ({
      from_hour: n * 2,
      to_hour: n * 2 + 2,
      ...within((time) => Math.floor(new Date(time).getHours() / 2) === n),
    })),
    min_scored: 20,
    not_counted: [
      'mail',
      'linkedin',
      'bookings_elsewhere',
      'meetings_not_joined',
      'came_back',
      'callback_time',
      'worth',
    ],
    not_read: [],
  };
}
