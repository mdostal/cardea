// What Conversations is narrowed to (s34, PANT-3817). All of it is in the address, so a view can be kept, sent on and
// gone back to, with one exception: a search with three digits or more may be somebody's phone number, so it stays out
// of the address and lives in this tab's history entry.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'wouter';
import type { ConversationFilter, ConversationKind, ConversationMark } from '../api/operations';
import { boundsOf, type Period, periodOf } from './period';

export interface TypeChoice {
  value: string;
  label: string;
  /** Null is everything but the tests, spam and what is archived. */
  kind: ConversationKind | null;
  /** One of them, and several, in a sentence. */
  one: string;
  many: string;
}

export const TYPES: readonly TypeChoice[] = [
  { value: 'all', label: 'All', kind: null, one: 'conversation', many: 'conversations' },
  { value: 'calls', label: 'Calls', kind: 'call', one: 'call', many: 'calls' },
  { value: 'missed', label: 'Missed', kind: 'missed', one: 'missed call', many: 'missed calls' },
  { value: 'messages', label: 'Messages', kind: 'message', one: 'message', many: 'messages' },
  { value: 'meetings', label: 'Meetings', kind: 'meeting', one: 'meeting', many: 'meetings' },
  { value: 'typed', label: 'Typed', kind: 'typed', one: 'typed conversation', many: 'typed conversations' },
  { value: 'tests', label: 'Tests', kind: 'test', one: 'test', many: 'tests' },
  { value: 'spam', label: 'Spam', kind: 'spam', one: 'spam conversation', many: 'spam conversations' },
  {
    value: 'archived',
    label: 'Archived',
    kind: 'archived',
    one: 'archived conversation',
    many: 'archived conversations',
  },
];

/** What a list opened from Insights is narrowed to besides (PANT-3892), in words. */
export const MARKS: Readonly<Record<ConversationMark, string>> = {
  answered: 'Answered',
  put_through: 'Put through',
  reached: 'Put through and taken',
  hung_up: 'Caller hung up',
  unread: 'Message not read',
  booked: 'Booked a meeting',
  withheld: 'Number withheld',
  scored: 'Scored',
  rated_good: 'You rated it good',
  rated_needs_work: 'You rated it needs work',
  follow_up_open: 'Follow-up open',
  follow_up_late: 'Follow-up late',
};
const isMark = (value: string | null): value is ConversationMark => value !== null && Object.hasOwn(MARKS, value);

/** `8-10` as two hours of the day; null for anything else. */
function hoursOf(text: string | null): { from: number; to: number } | null {
  const [, from, to] = /^(\d{1,2})-(\d{1,2})$/.exec(text ?? '')?.map(Number) ?? [];
  return from !== undefined && to !== undefined && from < to && to <= 24 ? { from, to } : null;
}

/** An hour of the day as this browser writes one. */
export const hourWords = (hour: number) => new Date(2026, 0, 1, hour).toLocaleTimeString([], { hour: 'numeric' });

export const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const EVERY = TYPES[0] as TypeChoice;

/** Addresses from before s34 said how a call ended. */
const OLD: Readonly<Record<string, string>> = { missed: 'missed', message_taken: 'messages' };

export interface Filters {
  type: TypeChoice;
  people: boolean;
  line: string | null;
  period: Period;
  from: string;
  to: string;
  /** What is in the search box, and what the list is asked for a moment later. */
  typed: string;
  query: string;
  /** Something narrows the list, the type left aside. */
  narrowed: boolean;
  bounds: { since?: string; until?: string };
  /** What came of it and the hours of the day, as a list opened from Insights has them; null without. */
  also: { words: string; asked: Pick<ConversationFilter, 'only' | 'from_hour' | 'to_hour' | 'time_zone'> } | null;
  set(
    change: Partial<Record<'type' | 'view' | 'line' | 'when' | 'from' | 'to' | 'only' | 'hours', string | null>>,
  ): void;
  search(words: string): void;
  /** Takes everything off: the type, the line, the time and the words. */
  clear(): void;
  /** The conversations with these words, as a page of its own to come back from. */
  look(words: string): void;
}

const PRIVATE = 'cardeaSearch';
const isPrivate = (words: string) => (words.match(/\d/g)?.length ?? 0) >= 3;
const SETTLE_MS = 250;

function kept(): string {
  const state: unknown = window.history.state;
  const words = state && typeof state === 'object' ? (state as Record<string, unknown>)[PRIVATE] : null;
  return typeof words === 'string' ? words : '';
}

/** The history entry's state with these words, when they may not stand in the address. */
function stateFor(words: string): Record<string, unknown> {
  const { [PRIVATE]: _, ...rest } = (window.history.state ?? {}) as Record<string, unknown>;
  return isPrivate(words) ? { ...rest, [PRIVATE]: words } : rest;
}

export function useFilters(now: () => Date): Filters {
  const [params, setParams] = useSearchParams();
  const inAddress = params.get('q') ?? '';
  const [typed, setTyped] = useState(() => inAddress || kept());
  const [query, setQuery] = useState(typed.trim());
  const write = useRef(setParams);
  write.current = setParams;
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  /** Changes the address in place, with the words in the box as they are now. */
  const change = useCallback((edit: (next: URLSearchParams) => void, words: string, replace = true) => {
    window.clearTimeout(timer.current);
    setQuery(words);
    write.current(
      (old) => {
        const next = new URLSearchParams(old);
        edit(next);
        if (words === '' || isPrivate(words)) next.delete('q');
        else next.set('q', words);
        return next;
      },
      { replace, state: stateFor(words) },
    );
  }, []);

  // Back and forward: the words of that page of the history.
  useEffect(() => {
    const onPop = () => {
      window.clearTimeout(timer.current);
      const words = new URLSearchParams(window.location.search).get('q') || kept();
      setTyped(words);
      setQuery(words);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const period = periodOf(params.get('when'));
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const { since, until } = boundsOf(period, { from, to }, now());
  const line = params.get('line');
  const only = params.get('only');
  const hours = params.get('hours');
  const value = params.get('type') ?? OLD[params.get('outcome') ?? ''];
  const also = useMemo<Filters['also']>(() => {
    const mark = isMark(only) ? only : null;
    const between = hoursOf(hours);
    if (mark === null && between === null) return null;
    const words = [mark && MARKS[mark], between && `${hourWords(between.from)} to ${hourWords(between.to % 24)}`];
    return {
      words: words.filter(Boolean).join(', '),
      asked: {
        ...(mark ? { only: mark } : {}),
        ...(between ? { from_hour: between.from, to_hour: between.to } : {}),
        time_zone: browserZone(),
      },
    };
  }, [only, hours]);
  return useMemo(
    () => ({
      type: TYPES.find((one) => one.value === value) ?? EVERY,
      people: params.get('view') === 'people',
      line,
      period,
      from,
      to,
      typed,
      query,
      narrowed: line !== null || period !== 'any' || query !== '' || also !== null,
      bounds: { ...(since ? { since } : {}), ...(until ? { until } : {}) },
      also,
      set: (what) =>
        change((next) => {
          next.delete('outcome');
          if (what.type === undefined && value !== undefined) next.set('type', value);
          for (const [key, wanted] of Object.entries(what)) {
            if (wanted === null || wanted === '' || wanted === 'all' || wanted === 'any') next.delete(key);
            else next.set(key, wanted);
          }
        }, typed.trim()),
      search: (words) => {
        setTyped(words);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => change(() => {}, words.trim()), SETTLE_MS);
      },
      clear: () => {
        setTyped('');
        change((next) => {
          for (const key of ['type', 'outcome', 'line', 'when', 'from', 'to', 'only', 'hours']) next.delete(key);
        }, '');
      },
      look: (words) => {
        setTyped(words);
        change((next) => next.delete('view'), words, false);
      },
    }),
    [params, value, line, period, from, to, typed, query, since, until, also, change],
  );
}
