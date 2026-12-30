// The meetings of the selected receptionist (j3-meetings-ui), an entry of its own in the menu (PANT-3659):
// coming (what waits for the operator, what it is in now, what it will join), then past, what became of the
// rest. A past meeting opens its own page (`/meetings/<id>/notes`) with what was decided and who does what.
// Everything here is an operation; what a row shows afterwards is what `meetings.list` says, never a guess that a button worked.
//
// Approving takes the operation's own confirmation and lets one meeting in, no other of its series. It is
// not an approval of D41: those are given at a terminal only.

import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'wouter';
import { type CallOptions, OperationError } from '../api/client';
import type { MeetingRow } from '../api/operations';
import { NoReceptionist, useChosen } from '../app/chosen';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { StatusLine, type Tone } from '../components/StatusLine';
import { ChatImportForm } from '../meetings/ChatImportForm';
import { JoinForm } from '../meetings/JoinForm';
import { type MeetingAct, MeetingCard } from '../meetings/MeetingCard';
import { MeetingPage } from '../meetings/MeetingPage';
import { MeetingSound, useSoundKept } from '../meetings/MeetingSound';
import { MeetingStance } from '../meetings/MeetingStance';
import { OPENED, openMeeting } from '../meetings/open';
import { StartMeeting } from '../meetings/StartMeeting';
import { refusal } from '../meetings/text';
import { useAsk } from '../meetings/useAsk';
import { useMeetings } from '../meetings/useMeetings';
import { YourCalendars } from '../meetings/YourCalendars';
import { when } from '../records/text';

export const MEETINGS_PATH = '/meetings';

const TICK_MS = 15_000;

const soonest = (a: Placed, b: Placed) => Date.parse(a.meeting.starts_at) - Date.parse(b.meeting.starts_at);
const latest = (a: Placed, b: Placed) => soonest(b, a);

/** The sections, in the order they matter, in two groups: coming and past. A state that none names is past. */
const SECTIONS = [
  {
    id: 'held',
    group: 'coming',
    title: 'Held',
    hint: 'Cardea joins these only when you approve them.',
    states: ['held'],
    order: soonest,
  },
  { id: 'now', group: 'coming', title: 'Now', states: ['joining', 'in_meeting'], order: soonest },
  { id: 'upcoming', group: 'coming', title: 'Upcoming', states: ['scheduled'], order: soonest },
  { id: 'past', group: 'past', title: 'Past', states: null, order: latest },
] as const;

const GROUPS = [
  { id: 'coming', title: 'Coming' },
  { id: 'past', title: 'Past' },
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
const LAST_CALL = {
  title: 'Let this meeting take your last phone call?',
  detail:
    'Calling a meeting uses one of the calls your phone account holds at once. When you allow it, whoever rings while no call is free gets no ring, and you do not hear of them from Cardea.',
  action: 'Allow it',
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
  const sound = useSoundKept(slug);
  const now = useClock();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ tone: Tone; text: string } | null>(null);
  const { ask, sheet } = useAsk();
  /** Counts the reads asked for by hand: the operator's own calendars are read again with them. */
  const [reads, setReads] = useState(0);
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

  const act = (what: MeetingAct, { id, reason }: MeetingRow) => {
    const ref = { slug, id };
    const asking = (question: Parameters<typeof ask>[0]): CallOptions => ({ confirm: ask(question) });
    if (what === 'join_by_hand') return join.current?.focus();
    void run(async () => {
      switch (what) {
        case 'release':
          // It waits because it takes the last call: the yes says so (PANT-4256).
          if (reason === 'no_line_free')
            await client.call(
              'meetings.approve',
              { ...ref, last_call: true },
              asking({ ...LET_IN, detail: LAST_CALL.detail }),
            );
          else await client.call('meetings.approve', ref, asking(LET_IN));
          return { tone: 'ok', text: 'Approved: Cardea joins it at its start.' };
        case 'last_call': {
          const allowed = await client.call('meetings.approve', { ...ref, last_call: true }, asking(LAST_CALL));
          return {
            tone: 'ok',
            text:
              allowed.kind === 'done' && !allowed.data.changed
                ? 'You allowed that before.'
                : 'Allowed: this meeting may take your last phone call.',
          };
        }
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
      setReads((n) => n + 1);
      const result = await client.call('meetings.sync', { slug });
      const read = result.kind === 'done' ? result.data : { changed: 0, complete: true };
      const changed = read.changed === 1 ? '1 change' : `${read.changed || 'no'} changes`;
      const part = read.complete ? '' : ' Some entries could not be read, so nothing missing counts as cancelled.';
      return { tone: read.complete ? 'ok' : 'warn', text: `The calendar was read: ${changed}.${part}` };
    });

  /** The sections of one group that have something to say. */
  const shown = (id: (typeof GROUPS)[number]['id']) => {
    const group = GROUPS.find((one) => one.id === id);
    if (!group || !list || list.meetings.length === 0) return null;

    const sections = inSections(list.meetings).filter(
      (section) => section.group === group.id && (section.rows.length > 0 || section.id === 'held'),
    );
    if (sections.length === 0) return null;
    const level = group.id === 'coming' ? 3 : 2;
    const sectionList = sections.map((section) => {
      const Heading = level === 3 ? 'h3' : 'h2';
      return (
        <section key={section.id} className="card" aria-labelledby={`meetings-${section.id}`}>
          <Heading id={`meetings-${section.id}`}>
            {section.title}
            {section.rows.length > 0 ? <span className="small"> {section.rows.length}</span> : null}
          </Heading>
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
      );
    });
    return group.id === 'coming' ? (
      <section key={group.id} className="meetings-group" aria-labelledby="meetings-coming">
        <h2 id="meetings-coming">{group.title}</h2>
        {sectionList}
      </section>
    ) : (
      sectionList
    );
  };

  return (
    <>
      <StartMeeting
        slug={slug}
        meetings={list?.meetings ?? null}
        sound={sound.kept !== false && sound.kept !== 'not_asked'}
      />
      <MeetingSound slug={slug} kept={sound.kept} changed={sound.read} />
      <details className="card meeting-sound">
        <summary>How it is in meetings</summary>
        <MeetingStance slug={slug} of={null} label="In all its meetings" />
        <p className="small muted">A calendar or a single meeting can have its own choice.</p>
      </details>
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
      {shown('coming')}
      <YourCalendars slug={slug} meetings={list?.meetings ?? null} reads={reads} onChanged={reload} />
      {shown('past')}
      <JoinForm ref={join} slug={slug} onJoined={() => void reload()} />
      <ChatImportForm slug={slug} meetings={list?.meetings ?? []} onImported={() => void reload()} />
      {sheet}
    </>
  );
}

export function Meetings() {
  const chosen = useChosen();
  const { slug } = chosen;
  const { id, part } = useParams<{ id?: string; part?: string }>();
  return (
    <section aria-labelledby="screen-title" className="meetings-screen">
      <h1 id="screen-title">Meetings</h1>
      {slug && id && part === 'notes' ? (
        <MeetingPage key={`${slug}:${id}`} slug={slug} id={id} />
      ) : slug ? (
        <ReceptionistMeetings key={slug} slug={slug} />
      ) : (
        <NoReceptionist chosen={chosen} />
      )}
    </section>
  );
}
