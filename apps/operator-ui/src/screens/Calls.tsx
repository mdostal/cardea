// The call list: what the receptionist did while the operator was away (D35). Newest first, from
// `calls.list`; each row has the time, the outcome in its semantic colour and the duration, and opens
// the call detail. A row leads with who called and what about (PANT-3425), both the caller's own words, so the list
// carries the one mark. A call still in progress comes from the event stream and is pinned on top with the
// accent dot; it opens the live panel. Filters narrow by outcome and to today; "Load more" asks for
// a longer page (`calls.list` takes a limit, up to 500).
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'wouter';
import { createEventStore, useEvents } from '../api/events';
import { type CallSummary, type Untrusted, untrustedAt } from '../api/operations';
import { rowProps } from '../app/rows';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { CheckIcon, InfoIcon, PauseIcon } from '../components/icons';
import { Failed, Loading } from '../components/Loading';
import { UntrustedCard, UntrustedText } from '../components/UntrustedText';
import { liveSessions, reduceEvents, type SessionView } from '../live/reduce';
import { channelText, clock } from '../live/text';
import { channelName, missedWords, outcomeWords } from '../records/plain';
import { duration, isToday, MAX_PAGE, OUTCOME_FILTERS, outcomeTone, PAGE, when, whenInList } from '../records/text';
import { CallDetail } from './CallDetail';

const systemNow = () => new Date();

const WHEN = [
  { value: 'any', label: 'Any time', days: 0 },
  { value: 'today', label: 'Today', days: 0 },
  { value: 'week', label: 'Last 7 days', days: 7 },
  { value: 'month', label: 'Last 30 days', days: 30 },
] as const;

const ORDER = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'longest', label: 'Longest first' },
] as const;

export interface CallsProps {
  /** The clock for "today" and the live call's elapsed time; tests pass a fixed one. */
  now?: () => Date;
}

/** `/calls` is the list, `/calls/<id>` one call. */
export function CallsScreen(props: CallsProps) {
  const { id } = useParams<{ id?: string }>();
  return id ? <CallDetail id={id} /> : <Calls {...props} />;
}

function useLive(slug: string | null): SessionView[] {
  const { openStream } = useServices();
  const [store] = useState(createEventStore);
  useEffect(() => {
    store.clear();
    if (!slug) return;
    const handle = openStream({ slug, onEvent: (event) => store.add(event) });
    return () => handle.close();
  }, [store, slug, openStream]);
  const events = useEvents(store);
  return useMemo(() => liveSessions(reduceEvents(events)), [events]);
}

function LiveRow({ view, now }: { view: SessionView; now: Date }) {
  const start = view.session.startedAt;
  const { caller, channel } = view.session;
  return (
    <li className="call-row live-row" data-live={view.session.id} {...rowProps()}>
      <Link href={`/live/${encodeURIComponent(view.session.id)}`} aria-label="Live call, open the live panel">
        <span className="dot" aria-hidden="true" />
        <time>{start === null ? '' : when(new Date(start).toISOString(), now)}</time>
        <span className="who">
          {caller ? (
            <UntrustedText inline text={caller.text} source={caller.source} truncated={caller.truncated} />
          ) : null}
          {channel?.kind === 'message' ? <span className="small muted"> {channelText(channel)}</span> : null}
        </span>
        <span className="badge info">live</span>
        <span className="duration">{start === null ? '' : clock(now.getTime() - start)}</span>
      </Link>
    </li>
  );
}

export interface ListedCall {
  call: CallSummary;
  name?: Untrusted[string];
  about?: Untrusted[string];
}

/** Each call with who called and what about, from the list's `untrusted` part. */
export function withWords(calls: readonly CallSummary[], untrusted: Untrusted): ListedCall[] {
  return calls.map((call, i) => ({
    call,
    name: untrustedAt(untrusted, `calls[${i}].caller_name`),
    about: untrustedAt(untrusted, `calls[${i}].about`),
  }));
}

const OUTCOME_ICONS = { ok: CheckIcon, info: InfoIcon, warn: PauseIcon };

/** One call as Home and the call list show it: who, what about, then when, where and how it ended. */
export function CallRow({ row, now }: { row: ListedCall; now: Date }) {
  const { call, name, about } = row;
  const missed = missedWords(call.missed);
  const tone = missed ? 'warn' : outcomeTone(call.outcome);
  const Icon = OUTCOME_ICONS[tone];
  return (
    <li
      className="call-row"
      data-call={call.id}
      data-outcome={call.outcome.kind}
      {...(call.missed ? { 'data-missed': call.missed } : {})}
      {...rowProps()}
    >
      <Link href={`/calls/${encodeURIComponent(call.id)}`}>
        <strong className="call-who">
          {name?.text ? (
            <UntrustedText {...name} label="Caller" inline bare />
          ) : call.path === 'meeting' ? (
            'Meeting'
          ) : (
            'Unknown caller'
          )}
        </strong>
        <time dateTime={call.started_at}>{whenInList(call.started_at, now)}</time>
        {about?.text ? (
          <span className="call-about">
            <UntrustedText text={about.text} source="summary" label="About" inline bare />
          </span>
        ) : null}
        <span className="call-meta small muted">
          <span>{channelName(call)}</span>
          <span className={`badge ${tone}`}>
            <Icon />
            {missed || outcomeWords(call.outcome)}
          </span>
          <span className="duration">{duration(call.started_at, call.ended_at)}</span>
        </span>
      </Link>
    </li>
  );
}

const ended =
  (kind: string) =>
  ({ call }: ListedCall): boolean =>
    kind === 'missed' ? Boolean(call.missed) : call.outcome.kind === kind;

export const CALLS_MARK = 'In the caller’s own words';

export function Calls({ now = systemNow }: CallsProps) {
  const { client } = useServices();
  const { slug } = useSelection();
  const [limit, setLimit] = useState(PAGE);
  const [calls, setCalls] = useState<readonly ListedCall[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [params, setParams] = useSearchParams();
  const outcome = OUTCOME_FILTERS.find((f) => f.value === params.get('outcome'))?.value ?? 'all';
  const within = WHEN.find((w) => w.value === params.get('when'))?.value ?? 'any';
  const order = ORDER.find((o) => o.value === params.get('sort'))?.value ?? 'newest';
  const search = params.get('q') ?? '';
  /** The filters live in the address, so a view can be kept, shared and gone back to. */
  const setFilter = (key: string, value: string, none: string) =>
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        if (value === none) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  const [round, setRound] = useState(0);
  const live = useLive(slug);
  // Another receptionist: start again from the first page.
  const [listed, setListed] = useState(slug);
  if (listed !== slug) {
    setListed(slug);
    setCalls(null);
    setLimit(PAGE);
  }
  const time = now();

  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` changes only to read the list again.
  useEffect(() => {
    if (!slug) return;
    let current = true;
    setFailed(false);
    client.call('calls.list', { slug, limit }).then(
      (result) => {
        if (current && result.kind === 'done') setCalls(withWords(result.data.calls, result.untrusted));
      },
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, [client, slug, limit, round]);

  /** What the search and the time leave; the buttons above the list count these by how they ended. */
  const found = useMemo(() => {
    const day = now();
    const words = search.trim().toLowerCase();
    const start = ({ call }: ListedCall) => Date.parse(call.started_at);
    const length = (row: ListedCall) => Date.parse(row.call.ended_at) - start(row);
    const from = WHEN.find((w) => w.value === within)?.days ?? 0;
    const sorted = [...(calls ?? [])].sort((a, b) =>
      order === 'longest' ? length(b) - length(a) : order === 'oldest' ? start(a) - start(b) : start(b) - start(a),
    );
    return sorted.filter(
      ({ call, name, about }) =>
        (within !== 'today' || isToday(call.started_at, day)) &&
        (from === 0 || day.getTime() - Date.parse(call.started_at) < from * 86_400_000) &&
        (words === '' || `${name?.text ?? ''} ${about?.text ?? ''}`.toLowerCase().includes(words)),
    );
  }, [calls, within, order, search, now]);
  const shown = outcome === 'all' ? found : found.filter(ended(outcome));

  const more = calls !== null && calls.length >= limit && limit < MAX_PAGE;

  return (
    <section aria-labelledby="screen-title" className="calls-screen">
      <h1 id="screen-title">Conversations</h1>
      <div className="filters">
        <label className="filter-search">
          <span className="small muted">Search </span>
          <input
            className="field"
            type="search"
            placeholder="A name or a word"
            value={search}
            onChange={(e) => setFilter('q', e.target.value, '')}
          />
        </label>
        <label>
          <span className="small muted">When </span>
          <select className="field" value={within} onChange={(e) => setFilter('when', e.target.value, 'any')}>
            {WHEN.map((w) => (
              <option key={w.value} value={w.value}>
                {w.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="small muted">Order </span>
          <select className="field" value={order} onChange={(e) => setFilter('sort', e.target.value, 'newest')}>
            {ORDER.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {calls !== null && calls.length > 0 ? (
        <>
          {/* biome-ignore lint/a11y/useSemanticElements: a group of buttons, not a form's fieldset */}
          <div className="on-page how-ended" role="group" aria-label="How it ended">
            {OUTCOME_FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                aria-pressed={outcome === f.value}
                onClick={() => setFilter('outcome', f.value, 'all')}
              >
                {f.label} <strong>{f.value === 'all' ? found.length : found.filter(ended(f.value)).length}</strong>
              </button>
            ))}
          </div>
          <p className="small muted" role="status">
            {shown.length === calls.length
              ? `${shown.length} ${shown.length === 1 ? 'conversation' : 'conversations'}`
              : `${shown.length} of ${calls.length} conversations`}
          </p>
        </>
      ) : null}
      {failed ? <Failed retry={() => setRound((n) => n + 1)}>The calls could not be read.</Failed> : null}
      {calls === null && !failed ? <Loading what="calls" lines={5} shape="rows" /> : null}
      {live.length > 0 ? (
        <ul className="calls" aria-label="Live now">
          {live.map((view) => (
            <LiveRow key={view.session.id} view={view} now={time} />
          ))}
        </ul>
      ) : null}
      {shown.length > 0 ? (
        <UntrustedCard mark={CALLS_MARK}>
          <ul className="calls" aria-label="Calls">
            {shown.map((row) => (
              <CallRow key={row.call.id} row={row} now={time} />
            ))}
          </ul>
        </UntrustedCard>
      ) : null}
      {calls !== null && shown.length === 0 && live.length === 0 ? (
        <EmptyState title="No calls">
          {calls.length === 0 ? (
            <>
              No call has come in yet. <Link href="/talk">Talk to it yourself</Link> to see how one looks.
            </>
          ) : (
            'No call matches.'
          )}
        </EmptyState>
      ) : null}
      {more ? (
        <Button variant="secondary" onClick={() => setLimit((n) => Math.min(MAX_PAGE, n + PAGE))}>
          Load more
        </Button>
      ) : null}
    </section>
  );
}
