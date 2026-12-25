// The call list: what the receptionist did while the operator was away (D35). Newest first, from
// `calls.list`; each row has the time, the outcome in its semantic colour and the duration, and opens
// the call detail. A call still in progress comes from the event stream and is pinned on top with the
// accent dot; it opens the live panel. Filters narrow by outcome and to today; "Load more" asks for
// a longer page (`calls.list` takes a limit, up to 500).
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'wouter';
import { createEventStore, useEvents } from '../api/events';
import type { CallSummary } from '../api/operations';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { liveSessions, reduceEvents, type SessionView } from '../live/reduce';
import { channelText, clock } from '../live/text';
import { channelName, outcomeWords } from '../records/plain';
import {
  duration,
  isToday,
  MAX_PAGE,
  OUTCOME_FILTERS,
  type OutcomeFilter,
  outcomeTone,
  PAGE,
  when,
} from '../records/text';
import { CallDetail } from './CallDetail';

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
    <li className="call-row live-row" data-live={view.session.id}>
      <Link href="/live" aria-label="Live call, open the live panel">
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

function CallRow({ call, now }: { call: CallSummary; now: Date }) {
  return (
    <li className="call-row" data-call={call.id} data-outcome={call.outcome.kind}>
      <Link href={`/calls/${encodeURIComponent(call.id)}`}>
        <time dateTime={call.started_at}>{when(call.started_at, now)}</time>
        <span className="who small muted">{channelName(call)}</span>
        <span className={`badge ${outcomeTone(call.outcome)}`}>{outcomeWords(call.outcome)}</span>
        <span className="duration">{duration(call.started_at, call.ended_at)}</span>
      </Link>
    </li>
  );
}

export function Calls({ now = systemNow }: CallsProps) {
  const { client } = useServices();
  const { slug } = useSelection();
  const [limit, setLimit] = useState(PAGE);
  const [calls, setCalls] = useState<readonly CallSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [outcome, setOutcome] = useState<OutcomeFilter>('all');
  const [today, setToday] = useState(false);
  const live = useLive(slug);
  // Another receptionist: start again from the first page.
  const [listed, setListed] = useState(slug);
  if (listed !== slug) {
    setListed(slug);
    setCalls(null);
    setLimit(PAGE);
  }
  const time = now();

  useEffect(() => {
    if (!slug) return;
    let current = true;
    setFailed(false);
    client.call('calls.list', { slug, limit }).then(
      (result) => {
        if (current && result.kind === 'done') setCalls(result.data.calls);
      },
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, [client, slug, limit]);

  const shown = useMemo(() => {
    const day = now();
    const sorted = [...(calls ?? [])].sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
    return sorted.filter(
      (call) => (outcome === 'all' || call.outcome.kind === outcome) && (!today || isToday(call.started_at, day)),
    );
  }, [calls, outcome, today, now]);

  const more = calls !== null && calls.length >= limit && limit < MAX_PAGE;

  return (
    <section aria-labelledby="screen-title" className="calls-screen">
      <h1 id="screen-title">Calls</h1>
      <div className="filters">
        <label>
          <span className="small muted">Outcome </span>
          <select className="field" value={outcome} onChange={(e) => setOutcome(e.target.value as OutcomeFilter)}>
            {OUTCOME_FILTERS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="small muted">When </span>
          <select
            className="field"
            value={today ? 'today' : 'any'}
            onChange={(e) => setToday(e.target.value === 'today')}
          >
            <option value="any">Any time</option>
            <option value="today">Today</option>
          </select>
        </label>
      </div>
      {failed ? <StatusLine tone="warn">Calls unavailable</StatusLine> : null}
      <ul className="calls" aria-label="Calls">
        {live.map((view) => (
          <LiveRow key={view.session.id} view={view} now={time} />
        ))}
        {shown.map((call) => (
          <CallRow key={call.id} call={call} now={time} />
        ))}
      </ul>
      {calls !== null && shown.length === 0 && live.length === 0 ? (
        <EmptyState title="No calls">{calls.length === 0 ? 'No call has come in yet.' : 'No call matches.'}</EmptyState>
      ) : null}
      {more ? (
        <Button variant="secondary" onClick={() => setLimit((n) => Math.min(MAX_PAGE, n + PAGE))}>
          Load more
        </Button>
      ) : null}
    </section>
  );
}
