// What one receptionist did, in figures (PANT-3892). A figure is a filter of `conversations.list` and nothing else: the
// same SQL that lists the conversations counts them, so a number and the list behind it cannot differ. Tests are never
// in a figure. Counts only: no text, name or number.
import type { Store } from '../store/sqlite.js';
import {
  type Condition,
  type ConversationFilter,
  type ConversationKind,
  type ConversationMark,
  KIND_TEST,
  LISTED_KINDS,
  marked,
  within,
} from './conversations.js';

/** The `types` and `only` of `conversations.list` that list what a figure counts; no type is everything but tests. */
export const FIGURES = {
  conversations: {},
  calls: { type: 'call' },
  answered: { type: 'call', only: 'answered' },
  missed: { type: 'missed' },
  withheld: { type: 'call', only: 'withheld' },
  put_through: { type: 'call', only: 'put_through' },
  reached: { type: 'call', only: 'reached' },
  hung_up: { type: 'call', only: 'hung_up' },
  messages: { type: 'message' },
  unread: { type: 'message', only: 'unread' },
  meetings: { type: 'meeting' },
  typed: { type: 'typed' },
  booked: { only: 'booked' },
  follow_ups: { only: 'follow_up_open' },
  follow_ups_late: { only: 'follow_up_late' },
  scored: { only: 'scored' },
  rated_good: { only: 'rated_good' },
  rated_needs_work: { only: 'rated_needs_work' },
} as const satisfies Readonly<Record<string, { type?: ConversationKind; only?: ConversationMark }>>;
export type Figure = keyof typeof FIGURES;
export const FIGURE_NAMES = Object.keys(FIGURES) as Figure[];

export interface FileFigures {
  counts: Record<Figure, number>;
  /** How long the conversations took together. */
  seconds: number;
  /** The scores of the scored ones added up. */
  scoreSum: number;
}

const LISTED = `(${LISTED_KINDS.map((kind) => KIND_TEST[kind]).join(' or ')})`;

export async function readFigures(store: Store, filter: ConversationFilter): Promise<FileFigures> {
  const values: string[] = [];
  const columns = FIGURE_NAMES.map((name) => {
    const { type, only }: { type?: ConversationKind; only?: ConversationMark } = FIGURES[name];
    const mark: Condition | undefined = only && marked(only, filter.today);
    values.push(...(mark?.values ?? []));
    const test = [type ? KIND_TEST[type] : LISTED, ...(mark ? [mark.sql] : [])].join(' and ');
    return `coalesce(sum(${test}), 0) as ${name}`;
  });
  const where = within(filter);
  const row = await store.get<Record<Figure | 'seconds' | 'score_sum', number>>(
    `select ${columns.join(', ')},
         coalesce(sum(case when ${LISTED} then max(0, unixepoch(c.ended_at) - unixepoch(c.started_at)) end), 0) as seconds,
         coalesce(sum(case when ${LISTED} then (select s.score from call_scores s where s.call_id = c.id) end), 0)
           as score_sum
       from calls c where ${where.sql}`,
    [...values, ...where.values],
  );
  return {
    counts: Object.fromEntries(FIGURE_NAMES.map((name) => [name, row?.[name] ?? 0])) as Record<Figure, number>,
    seconds: row?.seconds ?? 0,
    scoreSum: row?.score_sum ?? 0,
  };
}

export async function readCallTimes(
  store: Store,
  filter: ConversationFilter,
): Promise<{ at: string; missed: boolean }[]> {
  const { sql, values } = within(filter);
  const rows = await store.all<{ at: string; missed: 0 | 1 }>(
    `select c.ended_at as at, c.missed is not null as missed from calls c where ${KIND_TEST.call} and ${sql}`,
    values,
  );
  return rows.map((row) => ({ at: row.at, missed: row.missed === 1 }));
}

export async function readFirstAt(store: Store, filter: Pick<ConversationFilter, 'line'>): Promise<string | null> {
  const { sql, values } = within(filter);
  const row = await store.get<{ at: string | null }>(
    `select min(c.ended_at) as at from calls c where ${LISTED} and ${sql}`,
    values,
  );
  return row?.at ?? null;
}
