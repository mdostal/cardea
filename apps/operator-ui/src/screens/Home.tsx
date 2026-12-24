// Home (PANT-3419), the first screen after sign-in: what waits for you, with the action in place (booking requests,
// approvals, held replies, new messages), today's meetings, and the last conversations with a one-line summary.
// Summaries, titles and caller fields are outside text: they reach the screen only through `UntrustedText`, as text.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { type CallSummary, type UntrustedText as UntrustedValue, untrustedAt } from '../api/operations';
import { useApprovals } from '../app/approvals';
import { useSelection, useServices } from '../app/services';
import { useUnread } from '../app/unread';
import { EmptyState } from '../components/EmptyState';
import { UntrustedText } from '../components/UntrustedText';
import { HeldBookings } from '../inbox/HeldBookings';
import { useHeldRequests } from '../meetings/held';
import { TodayMeetings } from '../meetings/TodayMeetings';
import { channelName, outcomeWords } from '../records/plain';
import { when } from '../records/text';
import { ApprovalRow } from './Approvals';
import { NextSteps } from './NextSteps';

export const HOME_PATH = '/home';

/** How many conversations Home lists. */
export const LAST_CALLS = 5;

function useHeldReplies(slug: string): number | null {
  const { client } = useServices();
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    client.call('replies.list', { slug, state: 'held', limit: 50 }).then(
      (result) => live && result.kind === 'done' && setCount(result.data.replies.length),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, slug]);
  return count;
}

function Waiting({ slug }: { slug: string }) {
  const { items, now, loaded } = useApprovals();
  const held = useHeldRequests(slug);
  const replies = useHeldReplies(slug);
  const { count: unread } = useUnread();
  const nothing = loaded && held.loaded && items.length === 0 && held.held.length === 0 && !replies && !unread;
  return (
    <section className="card" aria-labelledby="home-waiting">
      <h2 id="home-waiting">Waiting for you</h2>
      <HeldBookings slug={slug} />
      {items.length > 0 ? (
        <ul className="approvals" aria-label="Approvals">
          {items.map((item) => (
            <ApprovalRow key={item.id} item={item} now={now} selected={false} />
          ))}
        </ul>
      ) : null}
      {replies || unread ? (
        <ul className="home-links">
          {replies ? (
            <li>
              <Link href="/replies">
                {replies === 1 ? '1 reply waits for your yes' : `${replies} replies wait for your yes`}
              </Link>
            </li>
          ) : null}
          {unread ? (
            <li>
              <Link href="/messages">{unread === 1 ? '1 new message' : `${unread} new messages`}</Link>
            </li>
          ) : null}
        </ul>
      ) : null}
      {nothing ? <EmptyState title="Nothing waits for you" /> : null}
    </section>
  );
}

interface Recent {
  call: CallSummary;
  summary?: UntrustedValue;
}

function LastConversations({ slug }: { slug: string }) {
  const { client } = useServices();
  const [recent, setRecent] = useState<readonly Recent[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      const list = await client.call('calls.list', { slug, limit: LAST_CALLS });
      if (!live || list.kind !== 'done') return;
      const calls = list.data.calls.slice(0, LAST_CALLS);
      setRecent(calls.map((call) => ({ call })));
      // One line each: the summary of each call, read on its own so one that fails leaves the others.
      const shown = await Promise.all(
        calls.map(async (call) => {
          try {
            const one = await client.call('calls.show', { slug, id: call.id });
            return { call, summary: one.kind === 'done' ? untrustedAt(one.untrusted, 'call.summary') : undefined };
          } catch {
            return { call };
          }
        }),
      );
      if (live) setRecent(shown);
    })().catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [client, slug]);

  return (
    <section className="card" aria-labelledby="home-last">
      <h2 id="home-last">Last conversations</h2>
      {failed ? <p className="muted">Conversations unavailable</p> : null}
      {recent === null && !failed ? <p className="muted">Loading…</p> : null}
      {recent?.length === 0 ? <EmptyState title="No conversations yet" /> : null}
      {recent && recent.length > 0 ? (
        <ul className="home-calls">
          {recent.map(({ call, summary }) => (
            <li key={call.id} data-call={call.id}>
              <Link href={`/calls/${encodeURIComponent(call.id)}`}>
                <strong>{channelName(call)}</strong>{' '}
                <time dateTime={call.started_at} className="small muted">
                  {when(call.started_at)}
                </time>
                <span className="small"> · {outcomeWords(call.outcome)}</span>
              </Link>
              {summary ? (
                <div className="one-line">
                  <UntrustedText text={summary.text} source="summary" truncated={summary.truncated} />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="small">
        <Link href="/calls">All conversations</Link>
      </p>
    </section>
  );
}

export function HomeScreen() {
  const { slug } = useSelection();
  return (
    <section aria-labelledby="screen-title" className="home-screen">
      <h1 id="screen-title">Home</h1>
      {slug ? (
        <>
          <NextSteps slug={slug} />
          <Waiting slug={slug} />
          <section className="card" aria-labelledby="home-today">
            <h2 id="home-today">Today's meetings</h2>
            <TodayMeetings slug={slug} />
          </section>
          <LastConversations slug={slug} />
        </>
      ) : (
        <EmptyState title="No receptionist selected" />
      )}
    </section>
  );
}
