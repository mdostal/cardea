// Home (PANT-3419), the first screen after sign-in: what waits for you, with the action in place (booking requests,
// approvals, held replies, new messages), what is left to set up, today's meetings, and the last conversations with
// who called and what about (PANT-3425), under one line that says how things stand. One main thing to do
// (PANT-3645): while "Get it ready" shows, its next step is it, and the title adds no "Switch answering on", which
// stays the list's last step. With nothing waiting, "Waiting for you" is one line, and "Get it ready" comes right after
// it in place of "No phone number yet" (PANT-3648), so its first open step is on the first screen. What it does for you (PANT-3534) and adding the app come last, closed.
// Summaries, titles and caller fields are outside text: they reach the screen only through `UntrustedText`, as text.

import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { own } from '../api/place';
import { useApprovals } from '../app/approvals';
import { NoReceptionist, useChosen } from '../app/chosen';
import { useConnections } from '../app/connections';
import { useNameOf } from '../app/receptionists';
import { rowProps } from '../app/rows';
import { useScope } from '../app/scope';
import { useServices } from '../app/services';
import { useUnread } from '../app/unread';
import { useWaiting } from '../app/waiting';
import { EmptyState } from '../components/EmptyState';
import { Failed, Loading } from '../components/Loading';
import { UntrustedCard } from '../components/UntrustedText';
import { HeldBookings } from '../inbox/HeldBookings';
import { useHeldRequests } from '../meetings/held';
import { TodayMeetings } from '../meetings/TodayMeetings';
import { CALLS_MARK, CallRow, type ListedCall, withWords } from '../records/CallRow';
import { isToday } from '../records/text';
import { SetupFollowUp } from '../setup/SetupFollowUp';
import { useAssistantName } from '../talk/assistant-name';
import { ApprovalRow } from './Approvals';
import { NextStepsList, useNextSteps } from './NextSteps';
import { LinesDown, PhoneCard } from './PhoneNumbers';
import { SETTINGS_PATH } from './Settings';
import { WhatItDoes } from './WhatItDoes';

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
  const { rows, leaving, now } = useApprovals();
  const waiting = useWaiting();
  const replies = useHeldReplies(slug);
  const { count: unread } = useUnread();
  const nothing = waiting.loaded && waiting.count === 0 && rows.length === 0 && !replies && !unread;
  // "Nothing waits for you" arrives softly only after the last thing was decided here (PANT-3618), never on opening
  // Home, which somebody does many times a day.
  const hadSome = useRef(false);
  if (rows.length > 0 || waiting.count > 0) hadSome.current = true;
  if (nothing)
    // With nothing waiting it is one line, no picture (PANT-3648), so what is left to set up stays on the first screen.
    // HeldBookings stays: it says what became of the last booking request decided here.
    return (
      <section className="card home-nothing" aria-label="Waiting for you">
        <h2 id="home-waiting" className={hadSome.current ? 'arrives' : undefined}>
          Nothing waits for you
        </h2>
        <HeldBookings slug={slug} nested />
      </section>
    );
  return (
    <section className="card" aria-labelledby="home-waiting">
      <div className="card-h">
        <h2 id="home-waiting">Waiting for you</h2>
        {waiting.count > 0 ? (
          <span className="badge warn" data-testid="home-waiting-count" title={waiting.label}>
            <span aria-hidden="true">{waiting.count}</span>
            <span className="visually-hidden">{waiting.label}</span>
          </span>
        ) : null}
        {rows.length > 1 ? (
          <Link href="/approvals" className="small">
            Approve several at once
          </Link>
        ) : null}
      </div>
      <HeldBookings slug={slug} nested />
      {rows.length > 0 ? (
        <ul className="approvals" aria-label="Approvals">
          {rows.map((item) => (
            <ApprovalRow key={item.id} item={item} now={now} selected={false} compact leaving={leaving.has(item.id)} />
          ))}
        </ul>
      ) : null}
      {replies || unread ? (
        <ul className="home-links">
          {replies ? (
            <li {...rowProps()}>
              <Link href="/replies">
                {replies === 1 ? '1 reply waits for your yes' : `${replies} replies wait for your yes`}
              </Link>
            </li>
          ) : null}
          {unread ? (
            <li {...rowProps()}>
              <Link href="/messages">{unread === 1 ? '1 new message' : `${unread} new messages`}</Link>
            </li>
          ) : null}
        </ul>
      ) : null}
    </section>
  );
}

/** How many calls are read for today's count; more than that shows as "50+". */
const COUNTED = 50;

/** The last seven days, oldest first, with how many conversations each had. */
type Day = { day: string; count: number };
type Recent = { firstPhone: string | null; rows: readonly ListedCall[]; today: number; week: readonly Day[] } | null;

function weekOf(rows: readonly ListedCall[], now = new Date()): Day[] {
  return Array.from({ length: 7 }, (_, i) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (6 - i));
    return {
      day: date.toLocaleDateString([], { weekday: 'short' }),
      count: rows.filter(({ call }) => isToday(call.started_at, date)).length,
    };
  });
}

function useRecent(slug: string): { recent: Recent; failed: boolean; retry(): void } {
  const { client } = useServices();
  const [recent, setRecent] = useState<Recent>(null);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` changes only to read the list again.
  useEffect(() => {
    let live = true;
    setFailed(false);
    client.call('calls.list', { slug, limit: COUNTED, include_first_phone: !firstCallSeen(slug) }).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        const rows = withWords(result.data.calls, result.untrusted);
        setRecent({
          firstPhone: firstCallSeen(slug) ? null : (result.data.first_phone_id ?? null),
          rows: rows.slice(0, LAST_CALLS),
          today: rows.filter(({ call }) => isToday(call.started_at)).length,
          week: weekOf(rows),
        });
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [client, slug, round]);
  return { recent, failed, retry: () => setRound((n) => n + 1) };
}

const seenHere = new Set<string>();

function firstCallSeen(slug: string) {
  const key = `cardea.first-call.${slug}`;
  if (seenHere.has(key)) return true;
  try {
    return !!own.get(key);
  } catch {
    return false;
  }
}

function FirstCall({ slug, id, name }: { slug: string; id: string; name: string }) {
  const key = `cardea.first-call.${slug}`;
  useEffect(() => {
    try {
      own.set(key, '1');
    } catch {
      seenHere.add(key);
    }
  }, [key]);
  return (
    <p>
      {name} took its first call. <Link href={`/calls/${encodeURIComponent(id)}`}>Read the call</Link>
    </p>
  );
}

/**
 * The page's title says how things stand, in the receptionist's own name (PANT-3612), with the one thing to do. While
 * "Get it ready" shows (or is still read), the list holds the switch as its last step, so the title has no button.
 */
function Headline({
  slug,
  firstPhone,
  steps,
}: {
  slug: string;
  firstPhone?: string | null | undefined;
  steps: boolean;
}) {
  const connections = useConnections(slug);
  const assistant = useAssistantName(slug);
  const nameOf = useNameOf();
  const name = assistant ?? nameOf(slug);
  const on = connections?.answering;
  // While it still has to be taught or given a calendar, that is the thing to do; the list below leads there.
  const ready = (connections?.facts ?? 0) > 0 && connections?.has('booking') === true;
  return (
    <>
      <div className="home-head state-answering" data-on={on === undefined ? undefined : on ? 'yes' : 'no'}>
        <h1 id="screen-title">
          {on === undefined ? (
            'Home'
          ) : (
            <>
              <span className="visually-hidden">Home. </span>
              {on ? `${name} is answering` : `${name} is not answering people yet`}
            </>
          )}
        </h1>
        {on === undefined || steps ? null : (
          <Link href={SETTINGS_PATH} className={on ? 'btn btn-quiet' : ready ? 'btn btn-primary' : 'btn btn-secondary'}>
            {on ? 'Change' : 'Switch answering on'}
          </Link>
        )}
      </div>
      {firstPhone ? <FirstCall slug={slug} id={firstPhone} name={name} /> : null}
    </>
  );
}

/** What the week brought and what is booked, at a glance. Only what could be read. */
function StateStrip({ slug, recent }: { slug: string; recent: Recent }) {
  // These are the numbers of one receptionist, so the list they open is that one's too.
  const who = useScope().several ? `&who=${encodeURIComponent(slug)}` : '';
  const today = recent?.today ?? null;
  const { ahead, loaded } = useHeldRequests(slug);
  if (!loaded && today === null) return null;
  return (
    <ul className="state-strip" aria-label="Right now">
      {today === null ? null : (
        <li>
          <Link href={`/calls?when=today${who}`}>
            <strong>{today >= COUNTED ? `${COUNTED}+` : today}</strong> {today === 1 ? 'conversation' : 'conversations'}{' '}
            today
          </Link>
        </li>
      )}
      {recent && recent.week.some(({ count }) => count > 0) ? <Week week={recent.week} who={who} /> : null}
      {loaded ? (
        <li>
          <Link href="/calendar">
            <strong>{ahead}</strong> booked ahead
          </Link>
        </li>
      ) : null}
    </ul>
  );
}

/** The week as seven small bars; the words say the same for whoever does not see them. */
function Week({ week, who }: { week: readonly Day[]; who: string }) {
  const total = week.reduce((sum, { count }) => sum + count, 0);
  const most = Math.max(...week.map(({ count }) => count));
  return (
    <li className="week">
      <Link href={`/calls?when=week${who}`}>
        <span>
          <strong>{total >= COUNTED ? `${COUNTED}+` : total}</strong> in the last 7 days
        </span>
        <span className="week-bars" aria-hidden="true">
          {week.map(({ day, count }, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: seven days in order
            <span key={i} title={`${day}: ${count}`}>
              <i style={{ height: `${Math.round((count / most) * 100)}%` }} />
              {day.slice(0, 1)}
            </span>
          ))}
        </span>
      </Link>
    </li>
  );
}

function LastConversations({ recent, failed, retry }: ReturnType<typeof useRecent>) {
  const now = new Date();
  return (
    <section className="card" aria-labelledby="home-last">
      <h2 id="home-last">Last conversations</h2>
      {failed ? <Failed retry={retry}>The conversations could not be read.</Failed> : null}
      {recent === null && !failed ? <Loading what="conversations" shape="rows" /> : null}
      {recent?.rows.length === 0 ? (
        <EmptyState title="No conversations yet">
          <Link href="/talk">Talk to it yourself</Link>: the conversation shows up here.
        </EmptyState>
      ) : null}
      {recent && recent.rows.length > 0 ? (
        <>
          <UntrustedCard mark={CALLS_MARK}>
            <ul className="calls">
              {recent.rows.map((row) => (
                <CallRow key={row.call.id} row={row} now={now} />
              ))}
            </ul>
          </UntrustedCard>
          <p className="small">
            <Link href="/calls">All conversations</Link>
          </p>
        </>
      ) : null}
    </section>
  );
}

function HomeOf({ slug }: { slug: string }) {
  const calls = useRecent(slug);
  const steps = useNextSteps(slug);
  return (
    <>
      <Headline slug={slug} firstPhone={calls.recent?.firstPhone} steps={steps !== null} />
      <LinesDown />
      <StateStrip slug={slug} recent={calls.recent} />
      <div className="home-columns">
        <div>
          <Waiting slug={slug} />
          {/* While "Get it ready" shows (or is still read), it comes right after what waits, and its "Give it a phone
              line" step stands for "No phone number yet" (PANT-3648). Once the list is hidden or done, the card is back. */}
          <NextStepsList slug={slug} state={steps} />
          {steps === null ? <PhoneCard /> : null}
          <SetupFollowUp slug={slug} />
        </div>
        <div>
          <section className="card" aria-labelledby="home-today">
            <h2 id="home-today">Today's meetings</h2>
            <TodayMeetings slug={slug} calendarLink />
          </section>
          <LastConversations {...calls} />
        </div>
      </div>
      {/* Used less than the rest: below both columns, closed. Adding the app follows it (`InstallCard`). */}
      <WhatItDoes slug={slug} />
    </>
  );
}

export function HomeScreen() {
  const chosen = useChosen();
  const { slug } = chosen;
  return (
    <section aria-labelledby="screen-title" className="home-screen">
      {slug ? (
        <HomeOf key={slug} slug={slug} />
      ) : (
        <>
          <h1 id="screen-title">Home</h1>
          <NoReceptionist chosen={chosen} />
        </>
      )}
    </section>
  );
}
