// The call screen (s24-screen-shell): one window to keep open during a meeting, on a second monitor or a phone.
// It is a view on the live panel's event stream (D46 to D48), not a second pipeline: `screen.show` answers once
// with the meeting's times, its purpose and what the running service last saw, and the stream's `meeting.people`,
// `meeting.state` and `companion.note` events keep it current.
//
// - The band: "Only for you: keep this off a shared screen", the time left (a `timer`, never a live region), how many are on and the
//   purpose. Escape, or a tap on the band, blanks every panel until pressed again; Cardea cannot know what the
//   operator shares, so this is the guard.
// - Four panels, each one `aria-live="polite"` region: Notes holds the operator's own notes (s24-own-notes),
//   Research holds the brief and the lookups, Overview lists who is on, Cardea shows the inside step's private notes.
// - 1280 px and wider: three columns. From 768 px: Notes and Cardea side by side, Overview and Research in tabs
//   under the band. Under 768 px: the band, then four tabs with counts of what is new since each was last open.
//
// - The gate (s24-listening-gate): the screen's steps run only while Cardea is announced and listening. Otherwise
//   Notes and Cardea say why: not in this call, no longer in it, or who stopped it, in s18's words.
// - The points step (s24-points): Notes lists Cardea's quick points, pinned first, each with Hide and Pin
//   (`screen.point.hide`, `.pin`); the Overview lists what is agreed and still open, each naming its line;
//   Research lists the names and sites heard. The band says the screen's spend, "Notes and answers: 12¢ of 40¢ so
//   far"; at the limit Notes says the model steps stopped and own notes still work.
// - The research (s24-research): Research shows the booking's brief, its claims with sources, the names and sites
//   heard, each with Look up (`screen.lookup`), and what each lookup found, the homepage's description quoted with
//   its host and time.
// - Asking Cardea (s24-ask-cardea): the Cardea panel has a question box above its notes; "Thinking…" shows at once
//   and the answer names the lines and entries it came from. Each note shows its delivery state (s18). The panel
//   has no "say this" button; s18's replies stay on the live panel's meeting bar, as they target the meeting, not
//   one note.
//
// Names, the purpose and the notes are outside text and go through `UntrustedText` only.
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'wouter';
import { createEventStore, type EventStore, type StreamEvent, useEvents } from '../api/events';
import { type ScreenShow, type Untrusted, untrustedAt } from '../api/operations';
import { useMediaQuery } from '../app/media';
import { useServices } from '../app/services';
import { EmptyState } from '../components/EmptyState';
import { UntrustedText } from '../components/UntrustedText';
import { CompanionNotes, companionNotes } from '../live/CompanionNotes';
import { type Clock, useNow } from '../live/LiveHeader';
import { meetingFromEvents } from '../live/meeting';
import { AskCardea } from './AskCardea';
import { screenListening, stoppedText } from './listening';
import { OwnNotes, useOwnNotes } from './OwnNotes';
import { peopleText, type Roster, rosterOf, timeText } from './overview';
import {
  briefOf,
  candidatesOf,
  itemsOf,
  linesText,
  lookupsOf,
  lookupText,
  pointsOf,
  type ScreenCandidate,
  type ScreenItem,
  type ScreenLookupShown,
  type ScreenPoint,
  type ScreenSpendShown,
  SPEND_STOPPED,
  siteOf,
  spendOf,
  spendText,
} from './points';

/** The second monitor: three columns. */
export const SCREEN_THREE = '(min-width: 1280px)';
/** A tablet or a narrow window: two columns. Under it, a phone: the band and four tabs. */
export const SCREEN_TWO = '(min-width: 768px)';

export type ScreenPanel = 'notes' | 'cardea' | 'overview' | 'research';
const LABELS: Record<ScreenPanel, string> = {
  notes: 'Notes',
  cardea: 'Cardea',
  overview: 'Overview',
  research: 'Research',
};
const PHONE_TABS: readonly ScreenPanel[] = ['notes', 'cardea', 'overview', 'research'];
const SIDE_TABS: readonly ScreenPanel[] = ['overview', 'research'];

type Shown = { data: ScreenShow; untrusted: Untrusted };

function useStream(store: EventStore, slug: string | null) {
  const { openStream } = useServices();
  const last = useRef(slug);
  useEffect(() => {
    // Another receptionist's events never mix in; a store handed in with events keeps them on first open.
    if (last.current !== slug) store.clear();
    last.current = slug;
    if (!slug) return;
    const handle = openStream({ slug, onEvent: (event) => store.add(event) });
    return () => handle.close();
  }, [store, slug, openStream]);
}

function useShown(slug: string | null, id: string) {
  const { client } = useServices();
  const [shown, setShown] = useState<Shown | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    setShown(null);
    setFailed(null);
    if (!slug) return;
    let live = true;
    client.call('screen.show', { slug, id }).then(
      (answer) => {
        if (live && answer.kind === 'done') setShown({ data: answer.data, untrusted: answer.untrusted });
      },
      (error: unknown) => {
        if (live) setFailed(error instanceof Error ? error.message : 'The meeting could not be read.');
      },
    );
    return () => {
      live = false;
    };
  }, [client, slug, id]);
  return { shown, failed };
}

/** Blanks on Escape until Escape again, wherever the focus is. */
function useBlank(): [boolean, () => void] {
  const [blank, setBlank] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      setBlank((was) => !was);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return [blank, () => setBlank((was) => !was)];
}

function Purpose({ shown, line }: { shown: Shown | null; line?: boolean }) {
  const purpose = shown ? untrustedAt(shown.untrusted, 'purpose') : undefined;
  if (!purpose) return <span className="muted">{shown ? 'No purpose given' : 'Purpose not read yet'}</span>;
  return (
    <span className={line ? 'screen-one-line' : undefined}>
      <UntrustedText
        text={purpose.text}
        source={purpose.source}
        truncated={purpose.truncated}
        label="Calendar title"
        inline
      />
    </span>
  );
}

function Band({
  shown,
  roster,
  spend,
  now,
  blank,
  toggle,
}: {
  shown: Shown | null;
  roster: Roster | null;
  spend: ScreenSpendShown | null;
  now: Clock;
  blank: boolean;
  toggle(): void;
}) {
  const time = useNow(now, shown !== null);
  const meeting = shown?.data.meeting;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the tap is for a touch screen; the keyboard has Escape and the button inside.
    <header className="screen-band" data-blank={blank} onClick={toggle}>
      <strong className="screen-private">Only for you: keep this off a shared screen</strong>
      <span role="timer" aria-label="Time" data-timer>
        {meeting ? timeText(time, meeting.starts_at, meeting.ends_at) : '…'}
      </span>
      <span data-people>{peopleText(roster)}</span>
      <Purpose shown={shown} line />
      <span className="small" data-spend>
        {spendText(spend)}
      </span>
      <button
        type="button"
        className="btn btn-secondary"
        aria-pressed={blank}
        onClick={(event) => {
          event.stopPropagation();
          toggle();
        }}
      >
        {blank ? 'Show panels' : 'Hide panels'}
      </button>
    </header>
  );
}

function Items({ items, kind, title }: { items: readonly ScreenItem[]; kind: ScreenItem['kind']; title: string }) {
  const these = items.filter((item) => item.kind === kind);
  if (these.length === 0) return null;
  return (
    <>
      <h4>{title}</h4>
      <ul className="screen-items" aria-label={title}>
        {these.map((item) => (
          <li key={item.id} data-item={item.id}>
            {item.text ? (
              <UntrustedText
                text={item.text.text}
                source="companion_note"
                truncated={item.text.truncated}
                label="Cardea"
                inline
              />
            ) : null}{' '}
            <span className="small muted">{linesText(item.lines)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

function Overview({
  shown,
  roster,
  items,
  events,
  id,
}: {
  shown: Shown | null;
  roster: Roster | null;
  items: readonly ScreenItem[];
  events: readonly StreamEvent[];
  id: string;
}) {
  const live = meetingFromEvents(events);
  const state = live?.id === id && !live.over ? live.state : null;
  const unnamed = roster ? Math.max(0, roster.count - roster.recorders - roster.names.length) : 0;
  return (
    <>
      <h3>Who is on</h3>
      {state === 'sitting_in' ? (
        <p data-assistant>
          Your assistant <span className="badge info">AI, listening</span>
        </p>
      ) : state !== null && state !== 'joining' && state !== 'waiting' ? (
        <p data-assistant>
          Your receptionist <span className="badge info">AI, in the meeting</span>
        </p>
      ) : null}
      {roster === null ? (
        <p className="muted">
          {shown?.data.live === false
            ? 'This server runs no meetings, so who is on is not known here.'
            : 'Nobody seen yet.'}
        </p>
      ) : (
        <>
          <ul className="screen-people" aria-label="People">
            {roster.names.map((name, index) => (
              // The roster is the whole list each time; its order is its key.
              // biome-ignore lint/suspicious/noArrayIndexKey: names may repeat and carry no id.
              <li key={index}>
                <UntrustedText text={name.text} source="party" truncated={name.truncated} label="Name" inline />
              </li>
            ))}
          </ul>
          {unnamed > 0 ? (
            <p className="small muted">{unnamed === 1 ? '1 more, name not read' : `${unnamed} more, names not read`}</p>
          ) : null}
          {roster.recorders > 0 ? (
            <p className="small" data-recorders>
              {roster.recorders === 1 ? '1 recorder' : `${roster.recorders} recorders`}
            </p>
          ) : null}
        </>
      )}
      <h3>Purpose</h3>
      <p>
        <Purpose shown={shown} />
      </p>
      <h3>Agreed and still open</h3>
      {items.length === 0 ? (
        <p className="muted">Nothing yet.</p>
      ) : (
        <>
          <Items items={items} kind="agreed" title="Agreed" />
          <Items items={items} kind="open" title="Still open" />
        </>
      )}
    </>
  );
}

function Cardea({
  slug,
  shown,
  events,
  id,
}: {
  slug: string | null;
  shown: Shown | null;
  events: readonly StreamEvent[];
  id: string;
}) {
  const mine = useMemo(() => events.filter((event) => event.meetingId === id), [events, id]);
  const streamed = new Set(companionNotes(mine).map((note) => note.id));
  // Notes written before this window opened come from `screen.show`; the stream has only the ones since.
  const earlier = (shown?.data.notes ?? [])
    .map((note, index) => ({ note, text: shown ? untrustedAt(shown.untrusted, `notes[${index}].note`) : undefined }))
    .filter(({ note }) => !streamed.has(note.id));
  const live = meetingFromEvents(events);
  const sittingIn = live?.id === id && live.state === 'sitting_in' && !live.over;
  const stopped = screenListening(events, id, shown);
  const stop = stopped?.reason === 'listening_stopped' ? stoppedText(stopped) : null;
  const ask = slug ? <AskCardea slug={slug} id={id} events={events} shown={shown} /> : null;
  if (streamed.size === 0 && earlier.length === 0) {
    return (
      <>
        {ask}
        {stop ? (
          <EmptyState title={stop} />
        ) : sittingIn ? (
          <EmptyState title="No private notes yet">
            Cardea is listening and writes here when something is missing.
          </EmptyState>
        ) : (
          <EmptyState title="Cardea is not in this call, so no notes from it" />
        )}
      </>
    );
  }
  return (
    <>
      {ask}
      {stop ? (
        <p className="small" data-stopped>
          {stop}
        </p>
      ) : null}
      {earlier.length > 0 ? (
        <ul className="screen-earlier" aria-label="Earlier notes">
          {earlier.map(({ note, text }) => (
            <li key={note.id} data-note={note.id}>
              {text ? (
                <UntrustedText text={text.text} source="companion_note" truncated={text.truncated} label="Note" />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <CompanionNotes events={mine} />
    </>
  );
}

function PointRow({ point, act }: { point: ScreenPoint; act(point: ScreenPoint, what: 'hide' | 'pin'): void }) {
  return (
    <li data-point={point.id} data-pinned={point.pinned} data-hidden={point.hidden}>
      {point.hidden ? (
        <span className="muted">Hidden point</span>
      ) : point.text ? (
        <UntrustedText text={point.text.text} source="companion_note" truncated={point.text.truncated} label="Cardea" />
      ) : null}
      <span className="small muted">{linesText(point.lines)}</span>{' '}
      <button
        type="button"
        className="btn btn-secondary"
        aria-pressed={point.hidden}
        onClick={() => act(point, 'hide')}
      >
        {point.hidden ? 'Show' : 'Hide'}
      </button>{' '}
      <button type="button" className="btn btn-secondary" aria-pressed={point.pinned} onClick={() => act(point, 'pin')}>
        {point.pinned ? 'Unpin' : 'Pin'}
      </button>
    </li>
  );
}

/** Cardea's quick points under the operator's own notes, with Hide and Pin. */
function Points({
  slug,
  points,
  events,
  id,
}: {
  slug: string;
  points: readonly ScreenPoint[];
  events: readonly StreamEvent[];
  id: string;
}) {
  const { client } = useServices();
  const [failed, setFailed] = useState<string | null>(null);
  // What the last hide or pin answered, until the stream brings that point's next change.
  const [answered, setAnswered] = useState<Record<string, ScreenPoint & { seen: number }>>({});
  const seenOf = (pointId: string) =>
    events.filter((event) => event.type === 'screen.point' && event.meetingId === id && event.data.pointId === pointId)
      .length;
  const act = (point: ScreenPoint, what: 'hide' | 'pin') => {
    setFailed(null);
    const undo = what === 'hide' ? point.hidden : point.pinned;
    const seen = seenOf(point.id);
    const input = { slug, id, point: point.id, undo };
    (what === 'hide' ? client.call('screen.point.hide', input) : client.call('screen.point.pin', input)).then(
      (answer) => {
        if (answer.kind !== 'done') return;
        setAnswered((was) => ({
          ...was,
          [point.id]: { ...point, hidden: answer.data.hidden, pinned: answer.data.pinned, seen },
        }));
      },
      (error: unknown) => setFailed(error instanceof Error ? error.message : 'The point could not be changed.'),
    );
  };
  const current = points.map((point) => {
    const was = answered[point.id];
    return was !== undefined && was.seen === seenOf(point.id)
      ? { ...point, hidden: was.hidden, pinned: was.pinned }
      : point;
  });
  const shownPoints = [...current.filter((point) => point.pinned), ...current.filter((point) => !point.pinned)];
  return (
    <>
      {failed ? (
        <p className="small" role="alert">
          {failed}
        </p>
      ) : null}
      <ul className="screen-points" aria-label="Quick points">
        {shownPoints.map((point) => (
          <PointRow key={point.id} point={point} act={act} />
        ))}
      </ul>
    </>
  );
}

function LookupRow({ lookup }: { lookup: ScreenLookupShown }) {
  return (
    <li data-lookup={lookup.id} data-state={lookup.state}>
      {lookup.host ? (
        <UntrustedText text={lookup.host.text} source="party" truncated={lookup.host.truncated} label="Site" inline />
      ) : null}{' '}
      <span className="small muted">{lookupText(lookup)}</span>
      {siteOf(lookup) ? (
        <>
          {' '}
          <a href={siteOf(lookup)} target="_blank" rel="noopener noreferrer">
            Open site
          </a>
        </>
      ) : null}
      {lookup.description ? (
        <UntrustedText
          text={lookup.description.text}
          source="party"
          truncated={lookup.description.truncated}
          label="Its homepage says"
        />
      ) : null}
    </li>
  );
}

/**
 * The booking's brief, its claims with sources (s24-research), the names and sites heard with Look up
 * (`screen.lookup`), and what each lookup found: the homepage's own description, quoted with its host and time.
 */
function Research({
  slug,
  shown,
  events,
  id,
}: {
  slug: string | null;
  shown: Shown | null;
  events: readonly StreamEvent[];
  id: string;
}) {
  const { client } = useServices();
  const [answered, setAnswered] = useState<ScreenLookupShown[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const claims = briefOf(shown);
  const candidates = candidatesOf(events, id, shown);
  const lookups = lookupsOf(events, id, shown, answered);
  if (claims === null && candidates.length === 0 && lookups.length === 0)
    return <EmptyState title="No brief for this meeting" />;
  const lookUp = (candidate: ScreenCandidate) => {
    if (!slug) return;
    setFailed(null);
    client.call('screen.lookup', { slug, id, candidate: candidate.id }).then(
      (answer) => {
        if (answer.kind !== 'done') return;
        const row = answer.data.lookup;
        setAnswered((was) => [
          ...was.filter((l) => l.id !== row.id),
          {
            id: row.id,
            state: row.state,
            reason: row.reason,
            candidateId: row.candidate,
            host: untrustedAt(answer.untrusted, 'lookup.host'),
            description: untrustedAt(answer.untrusted, 'lookup.description'),
            at: row.at,
          },
        ]);
      },
      (error: unknown) => setFailed(error instanceof Error ? error.message : 'The lookup could not run.'),
    );
  };
  return (
    <>
      <h3>Brief</h3>
      {claims === null ? (
        <p className="muted">No brief for this meeting</p>
      ) : (
        <ul className="screen-brief" aria-label="Brief">
          {claims.map((claim, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the brief is read once and never reordered
            <li key={index} data-claim={index}>
              {claim.claim ? (
                <UntrustedText text={claim.claim.text} source="party" truncated={claim.claim.truncated} label="Claim" />
              ) : null}
              {claim.source ? (
                <UntrustedText
                  text={claim.source.text}
                  source="party"
                  truncated={claim.source.truncated}
                  label="Source"
                  inline
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {failed ? (
        <p className="small" role="alert">
          {failed}
        </p>
      ) : null}
      {candidates.length > 0 ? (
        <>
          <h3>Heard in the call</h3>
          <ul className="screen-candidates" aria-label="Names and sites heard">
            {candidates.map((candidate) => (
              <li key={candidate.id} data-candidate={candidate.id}>
                {candidate.text ? (
                  <UntrustedText
                    text={candidate.text.text}
                    source="party"
                    truncated={candidate.text.truncated}
                    label="Heard"
                    inline
                  />
                ) : null}{' '}
                <span className="small muted">{linesText(candidate.lines)}</span>{' '}
                <button type="button" className="btn btn-secondary" onClick={() => lookUp(candidate)}>
                  Look up
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {lookups.length > 0 ? (
        <>
          <h3>Looked up</h3>
          <ul className="screen-lookups" aria-label="Looked up">
            {lookups.map((lookup) => (
              <LookupRow key={lookup.id} lookup={lookup} />
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

function Panel({
  name,
  blank,
  tab = false,
  children,
}: {
  name: ScreenPanel;
  blank: boolean;
  /** Shown by a tab above it. */
  tab?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className="screen-panel"
      data-panel={name}
      {...(tab
        ? { id: `panel-${name}`, role: 'tabpanel', 'aria-labelledby': `tab-${name}` }
        : { 'aria-label': LABELS[name] })}
    >
      <h2>{LABELS[name]}</h2>
      {/* What the operator writes is not read back; what Cardea finds is. */}
      <div aria-live={name === 'notes' || blank ? 'off' : 'polite'} data-live-region>
        {blank ? <p className="muted screen-blank">Hidden. Press Escape or tap the band to show.</p> : children}
      </div>
    </section>
  );
}

/** How many items each panel holds, for the counts of what is new on a phone. */
function itemCounts(
  roster: Roster | null,
  events: readonly StreamEvent[],
  id: string,
  shown: Shown | null,
  ownNotes: number,
) {
  const notes = new Set([
    ...companionNotes(events.filter((event) => event.meetingId === id)).map((note) => note.id),
    ...(shown?.data.notes ?? []).map((note) => note.id),
  ]);
  const rosters = events.filter((event) => event.type === 'meeting.people' && event.meetingId === id).length;
  return {
    notes: ownNotes + pointsOf(events, id, shown).filter((point) => !point.hidden).length,
    cardea: notes.size,
    overview: rosters + (roster && rosters === 0 ? 1 : 0) + itemsOf(events, id, shown).length,
    research: candidatesOf(events, id, shown).length + lookupsOf(events, id, shown).length,
  };
}

function Tabs({
  tabs,
  open,
  choose,
  counts,
  seen,
}: {
  tabs: readonly ScreenPanel[];
  open: ScreenPanel;
  choose(panel: ScreenPanel): void;
  counts: Record<ScreenPanel, number>;
  seen: Record<ScreenPanel, number>;
}) {
  return (
    <div
      className="screen-tabs"
      role="tablist"
      aria-label="Panels"
      onKeyDown={(event) => {
        const at = tabs.indexOf(open);
        const to = {
          ArrowRight: (at + 1) % tabs.length,
          ArrowLeft: (at - 1 + tabs.length) % tabs.length,
          Home: 0,
          End: tabs.length - 1,
        }[event.key];
        const next = to === undefined ? undefined : tabs[to];
        if (!next) return;
        event.preventDefault();
        choose(next);
        event.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
      }}
    >
      {tabs.map((panel) => {
        const fresh = panel === open ? 0 : Math.max(0, counts[panel] - seen[panel]);
        return (
          <button
            key={panel}
            type="button"
            role="tab"
            id={`tab-${panel}`}
            aria-controls={panel === open ? `panel-${panel}` : undefined}
            tabIndex={panel === open ? 0 : -1}
            className={panel === open ? 'btn btn-primary' : 'btn btn-secondary'}
            aria-selected={panel === open}
            data-tab={panel}
            onClick={() => choose(panel)}
          >
            {LABELS[panel]}
            {fresh > 0 ? (
              <span className="badge info">
                {` ${fresh}`}
                <span className="visually-hidden"> new</span>
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export interface CallScreenProps {
  slug: string | null;
  id: string;
  /** The clock of the band's timer; tests pass a fake one. */
  now?: Clock;
  /** The event store; tests and replays pass one. */
  store?: EventStore;
}

export function CallScreen({ slug, id, now = Date.now, store: given }: CallScreenProps) {
  const [own] = useState(createEventStore);
  const store = given ?? own;
  useStream(store, slug);
  const events = useEvents(store);
  const { shown, failed } = useShown(slug, id);
  const roster = useMemo(() => rosterOf(events, id, shown), [events, id, shown]);
  const points = useMemo(() => pointsOf(events, id, shown), [events, id, shown]);
  const items = useMemo(() => itemsOf(events, id, shown), [events, id, shown]);
  const spend = useMemo(() => spendOf(events, id, shown), [events, id, shown]);
  const [blank, toggle] = useBlank();
  const [ownNotes, applyOwnNote] = useOwnNotes(shown, events, id);
  const three = useMediaQuery(SCREEN_THREE);
  const two = useMediaQuery(SCREEN_TWO);
  const layout = three ? 'three-columns' : two ? 'two-columns' : 'tabs';

  const counts = itemCounts(roster, events, id, shown, ownNotes.length);
  const [open, setOpen] = useState<ScreenPanel>('overview');
  const [seen, setSeen] = useState<Record<ScreenPanel, number>>({ notes: 0, cardea: 0, overview: 0, research: 0 });
  const countsRef = useRef(counts);
  countsRef.current = counts;
  useEffect(() => {
    setSeen((was) => (was[open] === counts[open] ? was : { ...was, [open]: counts[open] }));
  }, [open, counts[open]]);
  const choose = (panel: ScreenPanel) => {
    setSeen((was) => ({ ...was, [panel]: countsRef.current[panel] }));
    setOpen(panel);
  };

  useEffect(() => {
    const before = document.title;
    document.title = 'Call screen · Cardea';
    return () => {
      document.title = before;
    };
  }, []);

  const panel = (name: ScreenPanel, tab = false) => (
    <Panel key={name} name={name} blank={blank} tab={tab}>
      {name === 'overview' ? (
        <Overview shown={shown} roster={roster} items={items} events={events} id={id} />
      ) : name === 'cardea' ? (
        <Cardea slug={slug} shown={shown} events={events} id={id} />
      ) : name === 'notes' ? (
        slug ? (
          <OwnNotes
            slug={slug}
            meetingId={id}
            notes={ownNotes}
            apply={applyOwnNote}
            stopped={stoppedText(screenListening(events, id, shown))}
            limit={spend?.stopped ? SPEND_STOPPED : null}
          >
            {points.length > 0 ? <Points slug={slug} points={points} events={events} id={id} /> : null}
          </OwnNotes>
        ) : null
      ) : (
        <Research slug={slug} shown={shown} events={events} id={id} />
      )}
    </Panel>
  );

  if (!slug) {
    return (
      <main className="call-screen" data-layout={layout}>
        <EmptyState title="No receptionist chosen">
          Open the call screen from the live panel or a meeting card. <Link href="/live">Go to the live panel</Link>
        </EmptyState>
      </main>
    );
  }

  const tabOpen = layout === 'two-columns' && !SIDE_TABS.includes(open) ? 'overview' : open;
  return (
    <main className="call-screen" data-layout={layout} data-meeting={id} aria-label="Call screen">
      <h1 className="visually-hidden">Call screen</h1>
      <Band shown={shown} roster={roster} spend={spend} now={now} blank={blank} toggle={toggle} />
      {failed ? (
        <p className="small" role="alert">
          {failed}
        </p>
      ) : null}
      {layout === 'three-columns' ? (
        <div className="screen-columns">
          {panel('notes')}
          <div className="screen-middle">
            {panel('overview')}
            {panel('research')}
          </div>
          {panel('cardea')}
        </div>
      ) : layout === 'two-columns' ? (
        <>
          <Tabs tabs={SIDE_TABS} open={tabOpen} choose={choose} counts={counts} seen={seen} />
          {panel(tabOpen, true)}
          <div className="screen-columns">
            {panel('notes')}
            {panel('cardea')}
          </div>
        </>
      ) : (
        <>
          <Tabs tabs={PHONE_TABS} open={open} choose={choose} counts={counts} seen={seen} />
          {panel(open, true)}
        </>
      )}
      <p className="small screen-foot">
        The transcript is on the <Link href="/live">live panel</Link>.
      </p>
    </main>
  );
}
