// Conversations (s34, PANT-3817): what every receptionist in the scope talked about, newest first, from
// `conversations.list`, a page at a time. The buttons on top say what it was (a missed call and one that left a message
// are both calls) with the counts of everything stored, not only of what is loaded; the operator's own tests are left
// out until asked for. It can be narrowed to one phone line, a time and words. "People" shows each caller once
// (`People.tsx`). Names, numbers and what it was about are the callers' own words, so the list carries the one mark.
// A conversation still going on with any of them stands on top (`LiveRow.tsx`) and becomes its row when it ends.
import { type ReactNode, useEffect, useRef } from 'react';
import { Link, useParams } from 'wouter';
import { type ConversationSummary, untrustedAt } from '../api/operations';
import { type LiveConversation, useLiveNow } from '../app/live-now';
import { useScope } from '../app/scope';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { Failed, Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { UntrustedCard } from '../components/UntrustedText';
import { CALLS_MARK } from '../records/CallRow';
import { ConversationRow, type ListedConversation } from '../records/ConversationRow';
import { type Filters, TYPES, useFilters } from '../records/filters';
import { LoadMore, Partly, useNotRead } from '../records/ListParts';
import { LiveRow } from '../records/LiveRow';
import { PERIODS } from '../records/period';
import { PAGE } from '../records/text';
import { type Line, useLines } from '../records/useLines';
import { usePages } from '../records/usePages';
import { useRowSound } from '../records/useRowSound';
import { CallDetail } from './CallDetail';
import { People } from './People';
import { readable } from './PhoneLine';

const systemNow = () => new Date();

export interface CallsProps {
  /** The clock for "today" and the live call's elapsed time; tests pass a fixed one. */
  now?: () => Date;
}

/** `/calls` is the list, `/calls/<id>` one call. */
export function CallsScreen(props: CallsProps) {
  const { id } = useParams<{ id?: string }>();
  return id ? <CallDetail id={id} /> : <Calls {...props} />;
}

/** When the list is read again after a conversation ended: the service writes it a little later. */
const READ_AGAIN_MS = [300, 1500, 4000, 10_000];

/** What goes on now with those listed, newest first, and those just over until `listed` has their finished row. */
function useGoingOn(whose: string, listed: ReadonlySet<string>, refresh: () => void): LiveConversation[] {
  const { conversations, rejoined } = useLiveNow();
  const mine = conversations.filter((one) => whose.split(' ').includes(one.receptionist)).reverse();
  const read = useRef(refresh);
  read.current = refresh;
  const wait = mine.filter((one) => one.endedAt !== undefined && !listed.has(`${one.receptionist} ${one.id}`));
  const waiting = wait.map((one) => one.id).join(' ');
  useEffect(() => {
    if (waiting === '') return;
    const timers = READ_AGAIN_MS.map((ms) => setTimeout(() => read.current(), ms));
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [waiting]);
  // The connection was away: whatever ended meanwhile is in the store.
  const readAt = useRef(rejoined);
  useEffect(() => {
    if (readAt.current === rejoined) return;
    readAt.current = rejoined;
    read.current();
  }, [rejoined]);
  return mine.filter((one) => one.endedAt === undefined || wait.includes(one));
}

const DURING: Readonly<Record<string, string>> = {
  today: ' today',
  yesterday: ' yesterday',
  week: ' in the last 7 days',
  month: ' in the last 30 days',
  own: ' on these dates',
};

/** What was looked for and not found, as one sentence. */
export function noneWords(filters: Filters, line: string | null): string {
  const what = filters.people ? 'callers' : filters.type.many;
  const on = line ? ` on ${line}` : '';
  return `No ${what}${on}${DURING[filters.period] ?? ''}${filters.query ? ' with these words' : ''}.`;
}

function FilterBar({ filters, lines, search }: { filters: Filters; lines: readonly Line[]; search: boolean }) {
  const { line, period, set } = filters;
  const known = line === null || lines.some((one) => one.id === line);
  return (
    <div className="filters">
      {search ? (
        <label className="filter-search">
          <span className="small muted">Search </span>
          <input
            className="field"
            type="search"
            placeholder="A name, a number or a word"
            maxLength={200}
            value={filters.typed}
            onChange={(event) => filters.search(event.target.value)}
          />
        </label>
      ) : null}
      {lines.length > 1 || !known ? (
        <label>
          <span className="small muted">Phone line </span>
          <select className="field" value={line ?? ''} onChange={(event) => set({ line: event.target.value })}>
            <option value="">Every line</option>
            {lines.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
            {known ? null : <option value={line ?? ''}>A line that is no longer here</option>}
          </select>
        </label>
      ) : null}
      <label>
        <span className="small muted">When </span>
        <select
          className="field"
          value={period}
          onChange={(event) => set({ when: event.target.value, from: null, to: null })}
        >
          {PERIODS.map((one) => (
            <option key={one.value} value={one.value}>
              {one.label}
            </option>
          ))}
        </select>
      </label>
      {period === 'own' ? (
        <>
          <label>
            <span className="small muted">From </span>
            <input
              type="date"
              className="field"
              value={filters.from}
              max={filters.to || undefined}
              onChange={(event) => set({ from: event.target.value })}
            />
          </label>
          <label>
            <span className="small muted">Until, that day too </span>
            <input
              type="date"
              className="field"
              value={filters.to}
              min={filters.from || undefined}
              onChange={(event) => set({ to: event.target.value })}
            />
          </label>
        </>
      ) : null}
    </div>
  );
}

/** The buttons for what it was. Those of a kind that is not there are not drawn; Missed and Messages always are. */
function Types({ filters, counts }: { filters: Filters; counts: Record<string, number> | null }) {
  const pill = (value: string): ReactNode => {
    const one = TYPES.find((type) => type.value === value);
    if (!one) return null;
    const count = counts?.[one.kind ?? 'all'];
    const pressed = filters.type.value === value;
    if (!pressed && !count && ['meetings', 'typed', 'tests'].includes(value)) return null;
    return (
      <button
        key={value}
        type="button"
        className="type"
        aria-pressed={pressed}
        onClick={() => filters.set({ type: value })}
      >
        {one.label} {count === undefined ? null : <strong>{count}</strong>}
      </button>
    );
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of buttons, not a form's fieldset
    <div className="types" role="group" aria-label="What it was">
      {pill('all')}
      <span className="joined">
        {pill('calls')}
        {pill('missed')}
        {pill('messages')}
      </span>
      {pill('meetings')}
      {pill('typed')}
      {pill('tests')}
    </div>
  );
}

interface ListPage {
  rows: ListedConversation[];
  counts: Record<string, number>;
  next: string | null;
  not_read: string[];
  sensitive_withheld: boolean;
}

function NobodyYet({ lines }: { lines: readonly Line[] }) {
  const [line] = lines;
  return (
    <EmptyState title="Nobody has called yet" level={2}>
      {line ? (
        <>
          Ring <strong>{readable(line.number)}</strong> to hear how it answers, or{' '}
        </>
      ) : (
        <>
          <Link href="/numbers">Get a phone number</Link>, or{' '}
        </>
      )}
      <Link href="/talk">talk to it yourself</Link>.
    </EmptyState>
  );
}

export function Calls({ now = systemNow }: CallsProps) {
  const { client } = useServices();
  const scope = useScope();
  const filters = useFilters(now);
  const lines = useLines();
  const sound = useRowSound();
  const time = now();
  const slugs = scope.chosen.map((one) => one.slug);
  const whose = slugs.join(' ');
  const asked = {
    ...(filters.line ? { line: filters.line } : {}),
    ...filters.bounds,
    ...(filters.query ? { search: filters.query } : {}),
    limit: PAGE,
  };
  const { kind } = filters.type;
  const key = JSON.stringify([asked, filters.people ? null : kind]);

  const list = usePages<ListPage>(whose, filters.people ? '' : key, async (cursor) => {
    if (slugs.length === 0 || filters.people) return new Promise<never>(() => {});
    const result = await client.call('conversations.list', {
      slugs,
      ...asked,
      ...(kind ? { types: [kind] } : {}),
      ...(cursor ? { cursor } : {}),
    });
    if (result.kind !== 'done') throw new Error('not read');
    const { data, untrusted } = result;
    return {
      ...data,
      rows: data.conversations.map((row: ConversationSummary, i) => {
        const at = (field: string) => untrustedAt(untrusted, `conversations[${i}].${field}`);
        return {
          row,
          name: at('caller_name'),
          about: at('about'),
          listed: at('listed_as'),
          number: at('caller_number'),
        };
      }),
    };
  });

  const { pages, retry } = list;
  const first = pages?.[0];
  // A page read again for something new on top repeats rows of the one below it.
  const byId = new Map<string, ListedConversation>();
  for (const item of pages?.flatMap((page) => page.rows) ?? []) {
    const id = `${item.row.receptionist} ${item.row.id}`;
    if (!byId.has(id)) byId.set(id, item);
  }
  const rows = [...byId.values()];
  const live = useGoingOn(whose, new Set(byId.keys()), list.refresh);
  const notRead = useNotRead(pages);
  const none = first !== undefined && slugs.every((one) => first.not_read.includes(one));
  const total = first?.counts[kind ?? 'all'] ?? 0;
  const many = slugs.length > 1;
  const lineName = (id: string | null) =>
    id === null ? undefined : (lines.find((one) => one.id === id)?.name ?? undefined);
  const nothing = first !== undefined && !filters.narrowed && first.counts.all === 0 && !first.counts.test;

  const count = (
    <>
      {total} {total === 1 ? filters.type.one : filters.type.many}
      {notRead ? `, without ${notRead}` : ''}
    </>
  );
  /** How many there are, and the switch between what was said and who said it. */
  const head = (said: ReactNode) => (
    <div className="list-head">
      {/* biome-ignore lint/a11y/useSemanticElements: two buttons, not a form's fieldset */}
      <div className="switch" role="group" aria-label="Show">
        <button
          type="button"
          className="side"
          aria-pressed={!filters.people}
          onClick={() => filters.set({ view: null })}
        >
          Conversations
        </button>
        <button
          type="button"
          className="side"
          aria-pressed={filters.people}
          onClick={() => filters.set({ view: 'people' })}
        >
          People
        </button>
      </div>
      {said === null ? null : (
        <p className="small muted" role="status">
          {scope.several ? <span className="sr-only">{scope.name}, </span> : null}
          {said}
        </p>
      )}
    </div>
  );

  return (
    <section aria-labelledby="screen-title" className="calls-screen">
      <h1 id="screen-title">
        Conversations{scope.several ? <span className="title-scope"> {scope.name}</span> : null}
      </h1>
      {scope.gone ? (
        <StatusLine tone="info">{`That receptionist is not here. This is ${scope.name}.`}</StatusLine>
      ) : null}
      <FilterBar filters={filters} lines={lines} search={first?.sensitive_withheld !== true} />
      {filters.people ? null : <Types filters={filters} counts={none ? null : (first?.counts ?? null)} />}
      {filters.people ? null : head(first && !none ? count : null)}
      {filters.people ? (
        <People
          filters={filters}
          head={head}
          slugs={slugs}
          asked={asked}
          now={time}
          none={noneWords(filters, lineName(filters.line) ?? null)}
        />
      ) : (
        <>
          {list.failed || none ? (
            <Failed retry={retry}>Your conversations could not be read. Nothing is lost.</Failed>
          ) : notRead ? (
            <Partly who={notRead} retry={retry} />
          ) : null}
          {live.length > 0 || rows.length > 0 ? (
            <UntrustedCard mark={CALLS_MARK}>
              {live.length > 0 ? (
                <ul className="convos live-now" aria-label="Live now" data-several={many || undefined}>
                  {live.map((one) => (
                    <LiveRow key={`${one.receptionist} ${one.id}`} one={one} now={now} by={many} />
                  ))}
                </ul>
              ) : null}
              <ul className="convos" aria-label="Conversations" aria-busy={list.busy} data-several={many || undefined}>
                {rows.map((item) => (
                  <ConversationRow
                    key={`${item.row.receptionist} ${item.row.id}`}
                    item={item}
                    now={time}
                    by={many}
                    line={lines.length > 1 && filters.line === null ? lineName(item.row.line_id ?? null) : undefined}
                    hidden={first?.sensitive_withheld === true}
                    sound={sound}
                  />
                ))}
              </ul>
            </UntrustedCard>
          ) : null}
          {pages === null && !list.failed ? <Loading what="conversations" lines={5} shape="rows" /> : null}
          {first && !none && rows.length === 0 && live.length === 0 ? (
            nothing ? (
              <NobodyYet lines={lines} />
            ) : (
              <EmptyState title={noneWords(filters, lineName(filters.line) ?? null)} level={2}>
                <Button variant="secondary" onClick={filters.clear}>
                  Clear the filters
                </Button>
              </EmptyState>
            )
          ) : null}
          <LoadMore list={list} />
        </>
      )}
    </section>
  );
}
