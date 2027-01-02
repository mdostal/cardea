// The call in progress on the selected receptionist, as it happens. The panel listens to
// the event stream for the receptionist, keeps every event once (`createEventStore`), and draws
// everything from `reduceEvents`, so a reconnect or a replay is the same as watching live. With no
// call, it says "Quiet" with the last call's time and outcome from `calls.list`.
//
// When translation is on (ui-translation) and the call has translated lines, a switch shows or hides
// them; it changes only what this screen draws.
//
// Under the transcript sit the controls (`TakeoverBar`: say a line, take over, put through, end); the
// outcome card takes their place when the call ends.
//
// Beside the transcript (above it, collapsed, on a narrow screen) sits the media column: the meeting
// picture, the character and its voice, each saying so when this kind of call has none (s20-live-layout).
//
// A meeting is a call like any other here, with a bar above it that says so and leaves it (j3-meetings-ui).
//
// `/live/:id` opens with that session selected: a handover push lands here (s12-push). While the caller
// waits for the operator a note says so; when nobody took the call in time, it says a message was taken.
//
// While it is quiet, the notes and action items of the last call sit under it (PANT-3400), so they reach
// the operator on the first page without opening the call.
//
// Under the meeting bar sit the internal assistant's private notes and where each went (s18-private-notes).
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'wouter';
import { createEventStore, type EventStore, useEvents } from '../api/events';
import type { CallSummary } from '../api/operations';
import { useMediaQuery, WIDE } from '../app/media';
import { useSelection, useServices } from '../app/services';
import { CompanionNotes } from '../live/CompanionNotes';
import { type Clock, LiveHeader } from '../live/LiveHeader';
import { LiveTranscript, PendingThoughts } from '../live/LiveTranscript';
import { MediaColumn } from '../live/MediaColumn';
import { MeetingBar } from '../live/MeetingBar';
import { meetingFromEvents } from '../live/meeting';
import { OutcomeCard } from '../live/OutcomeCard';
import { RecordingToggle } from '../live/RecordingToggle';
import { liveSessions, reduceEvents, type SessionView, selectSession } from '../live/reduce';
import { SessionSwitcher } from '../live/SessionSwitcher';
import { TakeoverBar } from '../live/TakeoverBar';
import { outcomeText } from '../live/text';
import { NotesPanel } from '../records/Notes';
import { toOutcome } from '../records/text';

function useLiveStream(store: EventStore, slug: string | null) {
  const { openStream } = useServices();
  useEffect(() => {
    store.clear();
    if (!slug) return;
    const handle = openStream({
      slug,
      onEvent: (event) => store.add(event),
      // A call that ended while this page was away is in the list, not on the line.
      onLive: (now) => store.keep(now.get(slug) ?? new Set()),
      onRestart: () => store.clear(),
    });
    return () => handle.close();
  }, [store, slug, openStream]);
}

function lastCallLine(call: CallSummary): string {
  const ended = Date.parse(call.ended_at || call.started_at);
  const when = Number.isNaN(ended) ? '' : new Date(ended).toLocaleString();
  const { title } = outcomeText(toOutcome(call.outcome));
  return when ? `Last call ${when}: ${title.toLowerCase()}.` : `Last call: ${title.toLowerCase()}.`;
}

function Quiet({ slug }: { slug: string | null }) {
  const { client } = useServices();
  const [last, setLast] = useState<CallSummary | null>(null);
  useEffect(() => {
    setLast(null);
    if (!slug) return;
    let live = true;
    client.call('calls.list', { slug, limit: 1 }).then(
      (result) => {
        if (live && result.kind === 'done') setLast(result.data.calls[0] ?? null);
      },
      () => {
        // No call history yet (or not reachable): "Quiet" alone says enough.
      },
    );
    return () => {
      live = false;
    };
  }, [client, slug]);
  return (
    <>
      <div className="empty live-quiet">
        <h3>Quiet</h3>
        <p>{last ? lastCallLine(last) : 'No call in progress.'}</p>
        <p>
          <Link href="/talk">Talk to it</Link> to try a call.
        </p>
      </div>
      {slug && last ? (
        <div className="live-last-notes">
          <NotesPanel key={last.id} slug={slug} id={last.id} title="Notes of the last call" />
          <p className="small">
            <Link href={`/calls/${encodeURIComponent(last.id)}`}>Open the last call</Link>
          </p>
        </div>
      ) : null}
    </>
  );
}

const HANDOVER_NOTES: Partial<Record<NonNullable<SessionView['handover']>, string>> = {
  waiting: 'The caller asked for you and is waiting. Take over to talk to them.',
  phone: 'Nobody took the call here in time, so your phone is ringing.',
  message_taken: 'Nobody took the call in time, so the receptionist took a message.',
};

function HandoverNote({ view }: { view: SessionView }) {
  const note = view.handover === null ? undefined : HANDOVER_NOTES[view.handover];
  if (note === undefined) return null;
  return (
    <p className="handover-note" role="status" data-handover={view.handover}>
      {note}
    </p>
  );
}

export interface LivePanelProps {
  /** The clock for the elapsed time; tests pass a fake one. */
  now?: Clock;
  /** The event store; tests and replays pass one. Defaults to a store of the panel's own. */
  store?: EventStore;
}

export function LivePanel({ now, store: given }: LivePanelProps) {
  const { slug } = useSelection();
  const [own] = useState(createEventStore);
  const store = given ?? own;
  useLiveStream(store, slug);
  const events = useEvents(store);
  const state = useMemo(() => reduceEvents(events), [events]);
  const { id } = useParams<{ id?: string }>();
  const [chosen, setChosen] = useState<string | null>(id ?? null);
  useEffect(() => {
    if (id) setChosen(id);
  }, [id]);
  const view = selectSession(state, chosen);
  const live = liveSessions(state);
  const [showTranslations, setShowTranslations] = useState(true);
  const wide = useMediaQuery(WIDE);
  const translated = view?.lines.some((line) => line.kind !== 'event' && line.translation) ?? false;
  // Hosting, the opening waits for the guest: until one comes it is prepared, not said (PANT-4933).
  const openingPrepared = useMemo(
    () => view?.session.meeting === true && meetingFromEvents(events)?.waitingForGuest === true,
    [view?.session.meeting, events],
  );

  return (
    <section aria-labelledby="screen-title" className="live-screen">
      <h1 id="screen-title">Live</h1>
      {slug ? <MeetingBar key={`m-${slug}`} slug={slug} events={events} now={now} /> : null}
      <CompanionNotes events={events} />
      {view ? (
        <div className="live" data-session={view.session.id}>
          <SessionSwitcher live={live} selected={view.session.id} onSelect={setChosen} />
          <LiveHeader key={view.session.id} view={view} now={now} />
          <HandoverNote view={view} />
          {slug && !view.outcome ? <RecordingToggle key={`r-${view.session.id}`} slug={slug} view={view} /> : null}
          {translated ? (
            <label className="translation-switch">
              <input
                type="checkbox"
                checked={showTranslations}
                onChange={(event) => setShowTranslations(event.target.checked)}
              />{' '}
              Show translations
            </label>
          ) : null}
          {!view.outcome && <PendingThoughts lines={view.lines} />}
          <div className={wide ? 'conversation-body' : 'conversation-body stacked'}>
            {slug && <MediaColumn key={JSON.stringify([slug, view.session.id])} slug={slug} view={view} wide={wide} />}
            <LiveTranscript
              key={`t-${view.session.id}`}
              lines={view.lines}
              showTranslations={showTranslations}
              openingPrepared={openingPrepared}
            />
          </div>
          {view.outcome ? (
            <OutcomeCard outcome={view.outcome} />
          ) : slug ? (
            <TakeoverBar key={`c-${view.session.id}`} slug={slug} view={view} now={now} />
          ) : null}
        </div>
      ) : (
        <Quiet slug={slug} />
      )}
    </section>
  );
}
