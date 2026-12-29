// The figures of Insights in words, and the list of conversations each one opens (PANT-3892). The service counts a
// figure with the filters of `conversations.list` (`FIGURES` in apps/receptionist/src/calls/insights.ts); here stand
// the same filters as Conversations has them in its address. `test/contract/insights.test.ts` holds the two together.
import type { InsightCount, InsightFigures } from '../api/operations';

export interface Column {
  key: InsightCount;
  label: string;
  /** One of them and several, in what a screen reader hears of a number. */
  one: string;
  many: string;
  /** The part of the address of Conversations that lists them. */
  filters: Readonly<Record<string, string>>;
  /** Left out while nobody has any, as the list leaves out a type that is not there. */
  rare?: true;
}

const column = (
  key: InsightCount,
  label: string,
  words: readonly [string, string],
  filters: Column['filters'],
  rare?: true,
): Column => ({ key, label, one: words[0], many: words[1], filters, ...(rare ? { rare } : {}) });

export const DID: readonly Column[] = [
  column('conversations', 'All', ['conversation', 'conversations'], {}),
  column('calls', 'Calls', ['call', 'calls'], { type: 'calls' }),
  column('answered', 'Answered', ['answered call', 'answered calls'], { type: 'calls', only: 'answered' }),
  column('missed', 'Missed', ['missed call', 'missed calls'], { type: 'missed' }),
  column('people', 'People', ['person', 'people'], { view: 'people' }),
  column('put_through', 'Put through', ['call put through', 'calls put through'], {
    type: 'calls',
    only: 'put_through',
  }),
  column('messages', 'Messages', ['message', 'messages'], { type: 'messages' }),
  column('booked', 'Booked', ['conversation with a booking', 'conversations with a booking'], { only: 'booked' }),
  column('meetings', 'Meetings', ['meeting', 'meetings'], { type: 'meetings' }, true),
  column('typed', 'Typed', ['typed conversation', 'typed conversations'], { type: 'typed' }, true),
];

export const WENT: readonly Column[] = [
  column('reached', 'Put through and taken', ['call put through and taken', 'calls put through and taken'], {
    type: 'calls',
    only: 'reached',
  }),
  column('hung_up', 'Caller hung up', ['call the caller hung up on', 'calls the caller hung up on'], {
    type: 'calls',
    only: 'hung_up',
  }),
  column('unread', 'Messages not read', ['message not read', 'messages not read'], {
    type: 'messages',
    only: 'unread',
  }),
  column(
    'follow_ups',
    'Follow-ups open',
    ['conversation with a follow-up open', 'conversations with a follow-up open'],
    {
      only: 'follow_up_open',
    },
  ),
  column(
    'follow_ups_late',
    'Follow-ups late',
    ['conversation with a late follow-up', 'conversations with a late follow-up'],
    {
      only: 'follow_up_late',
    },
  ),
  column('rated_good', 'You rated good', ['conversation you rated good', 'conversations you rated good'], {
    only: 'rated_good',
  }),
  column(
    'rated_needs_work',
    'You rated needs work',
    ['conversation you rated needs work', 'conversations you rated needs work'],
    { only: 'rated_needs_work' },
  ),
];

export const SCORED = column('scored', 'Scored', ['scored conversation', 'scored conversations'], { only: 'scored' });
export const WITHHELD = column('withheld', 'Withheld', ['call', 'calls'], { type: 'calls', only: 'withheld' });

export const columnOf = (key: InsightCount): Column =>
  [...DID, ...WENT, SCORED, WITHHELD].find((one) => one.key === key) as Column;

export const counted = (n: number, { one, many }: Pick<Column, 'one' | 'many'>) => `${n} ${n === 1 ? one : many}`;

/** "3 h 20 min", "12 min", "40 s". */
export function talked(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return minutes % 60 === 0 ? `${minutes / 60} h` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Against the time before, in words and without a colour: more calls is neither good nor bad. */
export function against(now: number, before: number): string {
  if (now === before) return 'Same as before';
  return `${Math.abs(now - before)} ${now > before ? 'more' : 'fewer'} than before`;
}

/** What the page says of the kinds the service does not count; one it does not know is left out. */
export const NOT_COUNTED: Readonly<Record<string, string>> = {
  mail: 'mail threads',
  linkedin: 'LinkedIn conversations',
  bookings_elsewhere: 'bookings that came from no conversation here',
  meetings_not_joined: 'meetings it could not join',
  came_back: 'how many people called before',
};
export const NOT_RECORDED: Readonly<Record<string, string>> = {
  callback_time: 'how soon you called back',
  worth: 'what a conversation was worth to you',
};

export type Sorting = { by: InsightCount | 'talked_seconds' | 'score'; most: boolean } | null;

export interface Row {
  slug: string;
  figures: InsightFigures;
}

/** By one figure, those without it last; without a sorting in the order given. */
export function sorted(rows: readonly Row[], sorting: Sorting): readonly Row[] {
  if (sorting === null) return rows;
  const { by, most } = sorting;
  return [...rows].sort((a, b) => {
    const [x, y] = [a.figures[by], b.figures[by]];
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return most ? y - x : x - y;
  });
}
