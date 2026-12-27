// The meetings of the selected receptionist (j3-meetings-ui): what waits for the operator, what it is in
// now, what it will join, and what became of the rest. Everything here is an operation; what a row shows
// afterwards is what `meetings.list` says, never a guess that a button worked.
//
// Approving takes the operation's own confirmation and lets one meeting in, no other of its series. It is
// not an approval of D41: those are given at a terminal only.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { type CallOptions, OperationError } from '../api/client';
import type { MeetingRow } from '../api/operations';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { StatusLine, type Tone } from '../components/StatusLine';
import { ChatImportForm } from '../meetings/ChatImportForm';
import { JoinForm } from '../meetings/JoinForm';
import { type MeetingAct, MeetingCard } from '../meetings/MeetingCard';
import { OPENED, openMeeting } from '../meetings/open';
import { refusal } from '../meetings/text';
import { useAsk } from '../meetings/useAsk';
import { useMeetings } from '../meetings/useMeetings';
import { when } from '../records/text';

export const MEETINGS_PATH = '/meetings';

const TICK_MS = 15_000;

const soonest = (a: Placed, b: Placed) => Date.parse(a.meeting.starts_at) - Date.parse(b.meeting.starts_at);
const latest = (a: Placed, b: Placed) => soonest(b, a);

/** The sections, in the order they matter; a state that none names is in the last one. */
const SECTIONS = [
  {
    id: 'held',
    title: 'Held',
    hint: 'Cardea joins these only when you approve them.',
    states: ['held'],
    order: soonest,
  },
  { id: 'now', title: 'Now', states: ['joining', 'in_meeting'], order: soonest },
  { id: 'upcoming', title: 'Upcoming', states: ['scheduled'], order: soonest },
  { id: 'past', title: 'Past and not joined', states: null, order: latest },
] as const;

const NAMED: readonly string[] = SECTIONS.flatMap(({ states }) => states ?? []);

interface Placed {
  meeting: MeetingRow;
  /** Its place in the answer, which keys its outside text. */
  index: number;
}

/** The meetings of each section, in the order it shows them. */
export function inSections(meetings: readonly MeetingRow[]) {
  const placed = meetings.map((meeting, index) => ({ meeting, index }));
  return SECTIONS.map((section) => ({
    ...section,
    rows: placed
      .filter(({ meeting: { state } }) =>
        section.states === null ? !NAMED.includes(state) : (section.states as readonly string[]).includes(state),
      )
      .sort(section.order),
  }));
}

function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const LET_IN = {
  title: 'Let Cardea join this meeting?',
  detail: 'It goes in at the start and says its opening line. Other meetings of a series stay held.',
  action: 'Approve',
} as const;
const KEEP_OUT = {
  title: 'Decline this meeting?',
  detail: 'Cardea does not join it, its link is deleted, and nobody is told. This cannot be taken back.',
  action: 'Decline',
  variant: 'danger',
} as const;

function ReceptionistMeetings({ slug }: { slug: string }) {
  const { client } = useServices();
  const { list, problem, reload } = useMeetings(slug);
  const now = useClock();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ tone: Tone; text: string } | null>(null);
  const { ask, sheet } = useAsk();
  const status = useRef<HTMLDivElement>(null);
  const join = useRef<HTMLInputElement>(null);
  const acted = useRef(false);
  // `busy` at once: two presses can come before the page is drawn again.
  const running = useRef(false);

  // The pressed button can go with its row: then the focus goes to what happened, not to the page's top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is the new list that takes the button away
  useEffect(() => {
    if (acted.current && document.activeElement === document.body) status.current?.focus();
    acted.current = false;
  }, [list]);

  const run = async (work: () => Promise<{ tone: Tone; text: string }>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setSaid(null);
    try {
      setSaid(await work());
      acted.current = true;
      await reload();
    } catch (error) {
      if (!(error instanceof OperationError && error.code === 'confirm_declined')) {
        setSaid({ tone: 'warn', text: refusal(error) });
        void reload();
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const act = (what: MeetingAct, { id }: MeetingRow) => {
    const ref = { slug, id };
    const asking = (question: Parameters<typeof ask>[0]): CallOptions => ({ confirm: ask(question) });
    if (what === 'join_by_hand') return join.current?.focus();
    void run(async () => {
      switch (what) {
        case 'release':
          await client.call('meetings.approve', ref, asking(LET_IN));
          return { tone: 'ok', text: 'Approved: Cardea joins it at its start.' };
        case 'refuse':
          await client.call('meetings.decline', ref, asking(KEEP_OUT));
          return { tone: 'ok', text: 'Declined: Cardea keeps out of it.' };
        case 'leave':
          await client.call('meetings.leave', ref);
          return { tone: 'ok', text: 'Cardea leaves the meeting.' };
        case 'hand_over':
          await client.call('meetings.leave', { ...ref, handed_over: true });
          return { tone: 'ok', text: 'Cardea leaves the meeting to you.' };
        case 'open': {
          const opened = await openMeeting(client, ref);
          return { tone: opened === 'nothing' ? 'warn' : 'info', text: OPENED[opened] };
        }
      }
    });
  };

  const sync = () =>
    run(async () => {
      const result = await client.call('meetings.sync', { slug });
      const read = result.kind === 'done' ? result.data : { changed: 0, complete: true };
      const changed = read.changed === 1 ? '1 change' : `${read.changed || 'no'} changes`;
      const part = read.complete ? '' : ' Some entries could not be read, so nothing missing counts as cancelled.';
      return { tone: read.complete ? 'ok' : 'warn', text: `The calendar was read: ${changed}.${part}` };
    });

  return (
    <>
      <div className="meeting-top">
        <Button variant="secondary" aria-disabled={busy} onClick={sync}>
          Read the calendar now
        </Button>
        <div ref={status} tabIndex={-1} className="meeting-said">
          {said ? <StatusLine tone={said.tone}>{said.text}</StatusLine> : null}
        </div>
      </div>
      {problem === 'offline' ? (
        <StatusLine tone="warn">
          Cardea does not answer.
          {list ? ` This is the list as it was at ${when(new Date(list.readAt).toISOString())}.` : ' Trying again.'}
        </StatusLine>
      ) : null}
      {problem === 'failed' ? <StatusLine tone="bad">Meetings unavailable</StatusLine> : null}
      {list === null && problem === null ? <p className="muted">Loading meetings…</p> : null}
      {list?.meetings.length === 0 ? (
        <EmptyState title="No meetings">
          Invite the address of this receptionist to a meeting, or have it join one below.
        </EmptyState>
      ) : null}
      <p className="small">
        Bookings the assistant took are in <Link href="/calendar">Calendar</Link>.
      </p>
      {list && list.meetings.length > 0
        ? inSections(list.meetings).map((section) =>
            section.rows.length === 0 && section.id !== 'held' ? null : (
              <section key={section.id} className="card" aria-labelledby={`meetings-${section.id}`}>
                <h2 id={`meetings-${section.id}`}>
                  {section.title}
                  {section.rows.length > 0 ? <span className="small"> {section.rows.length}</span> : null}
                </h2>
                {section.rows.length === 0 ? <p className="muted">Nothing waits for you.</p> : null}
                {'hint' in section && section.rows.length > 0 ? <p className="small muted">{section.hint}</p> : null}
                <ul className="meetings" aria-labelledby={`meetings-${section.id}`}>
                  {section.rows.map(({ meeting, index }) => (
                    <MeetingCard
                      key={meeting.id}
                      slug={slug}
                      meeting={meeting}
                      index={index}
                      untrusted={list.untrusted}
                      now={now}
                      busy={busy}
                      act={act}
                    />
                  ))}
                </ul>
              </section>
            ),
          )
        : null}
      <JoinForm ref={join} slug={slug} onJoined={() => void reload()} />
      <ChatImportForm slug={slug} meetings={list?.meetings ?? []} onImported={() => void reload()} />
      {sheet}
    </>
  );
}

export function Meetings() {
  const { slug } = useSelection();
  return (
    <section aria-labelledby="screen-title" className="meetings-screen">
      <h1 id="screen-title">Meetings</h1>
      {slug ? (
        <ReceptionistMeetings key={slug} slug={slug} />
      ) : (
        <EmptyState title="No receptionist selected">Choose a receptionist in the top bar.</EmptyState>
      )}
    </section>
  );
}
