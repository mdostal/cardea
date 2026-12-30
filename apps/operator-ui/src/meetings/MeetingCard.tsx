// One meeting on the Meetings screen: when, where, how it is joined, what became of it and why, what the
// invitation says as marked text, and what the operator can do about it now. "Details" reads the meeting's
// history and its masked way in; the link and the digits are never shown.

import { useEffect, useId, useState } from 'react';
import { Link, useParams } from 'wouter';
import type { MeetingRecord, MeetingRow, Untrusted } from '../api/operations';
import { useServices } from '../app/services';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { StatusLine, type Tone } from '../components/StatusLine';
import { when } from '../records/text';
import { openCallScreen, useScreenBase } from '../screen/route';
import { MeetingCapture } from './MeetingCapture';
import { MeetingChat } from './MeetingChat';
import { MeetingCompanion } from './MeetingCompanion';
import { MeetingCover } from './MeetingCover';
import { MeetingFollowUp } from './MeetingFollowUp';
import { meetingPagePath } from './MeetingPage';
import { MeetingRecords } from './MeetingRecords';
import { MeetingStance } from './MeetingStance';
import { MeetingText } from './MeetingText';
import { MeetingWayIn } from './MeetingWayIn';
import {
  fixCommand,
  fixText,
  platformText,
  READY_AT_A_TERMINAL,
  READY_PLACES,
  reasonText,
  refusal,
  stateText,
  stillRunning,
  timeLeft,
  wayText,
} from './text';

/** What can be pressed on a meeting; the screen does it. */
export type MeetingAct = 'release' | 'last_call' | 'refuse' | 'leave' | 'hand_over' | 'open' | 'join_by_hand';

const TONES: Record<MeetingRow['state'], Tone> = {
  held: 'warn',
  scheduled: 'ok',
  joining: 'info',
  in_meeting: 'ok',
  ended: 'info',
  missed: 'warn',
  cancelled: 'info',
  skipped: 'warn',
  declined: 'info',
  failed: 'bad',
};

const ACTS: Partial<Record<MeetingRow['state'], readonly MeetingAct[]>> = {
  held: ['release', 'refuse', 'open'],
  scheduled: ['refuse', 'open'],
  joining: ['leave', 'open'],
  in_meeting: ['open', 'hand_over', 'leave'],
};

/** Where cover for me can still be set: a meeting still to come or under way (s19). */
const COVERABLE: readonly MeetingRow['state'][] = ['held', 'scheduled', 'joining', 'in_meeting'];

const LABELS: Record<MeetingAct, string> = {
  release: 'Approve',
  last_call: 'Let it take my last phone call',
  refuse: 'Decline',
  leave: 'Leave',
  hand_over: 'I am in it, leave',
  open: 'Open the meeting',
  join_by_hand: 'Join now',
};

function Details({ slug, id }: { slug: string; id: string }) {
  const { client } = useServices();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<{ meeting: MeetingRecord; untrusted: Untrusted } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const panel = useId();

  const { id: linked } = useParams<{ id?: string }>();
  useEffect(() => {
    if (linked === id) {
      setOpen(true);
      document.getElementById(panel)?.closest('li')?.scrollIntoView?.({ block: 'center' });
    }
  }, [linked, id, panel]);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setProblem(null);
    client.call('meetings.show', { slug, id }).then(
      (result) => {
        if (current && result.kind === 'done') setShown({ meeting: result.data.meeting, untrusted: result.untrusted });
      },
      (error) => {
        if (current) setProblem(refusal(error, 'The details are not available now.'));
      },
    );
    return () => {
      current = false;
    };
  }, [open, client, slug, id]);

  return (
    <>
      <Button variant="secondary" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
        Details
      </Button>
      <div id={panel} className="meeting-details" hidden={!open}>
        {problem ? <StatusLine tone="warn">{problem}</StatusLine> : null}
        {open && shown ? (
          <>
            <MeetingText untrusted={shown.untrusted} at="meeting" />
            <p className="small">
              Way in:{' '}
              {[shown.meeting.link, shown.meeting.number].filter((part) => part !== null).join(', ') || 'deleted'}
            </p>
            {shown.meeting.last_call ? (
              <p className="small">It may take the last call your phone account holds.</p>
            ) : null}
            <MeetingRecords slug={slug} meeting={shown.meeting} />
            <MeetingCapture slug={slug} id={id} />
            <MeetingChat slug={slug} id={id} />
            <MeetingFollowUp slug={slug} id={id} />
            <ol className="small" aria-label="History">
              {shown.meeting.history.map((entry) => (
                <li key={`${entry.at} ${entry.state} ${entry.reason}`}>
                  <time dateTime={entry.at}>{when(entry.at)}</time> {stateText(entry.state)}
                  {entry.reason ? `: ${reasonText(entry.state, entry.reason)}` : null}
                </li>
              ))}
            </ol>
          </>
        ) : null}
      </div>
    </>
  );
}

export interface MeetingCardProps {
  slug: string;
  meeting: MeetingRow;
  /** Its place in the answer of `meetings.list`, which keys its outside text. */
  index: number;
  untrusted: Untrusted;
  now: number;
  /** An action is under way somewhere on the screen; the buttons stay focusable. */
  busy: boolean;
  act(what: MeetingAct, meeting: MeetingRow): void;
}

export function MeetingCard({ slug, meeting, index, untrusted, now, busy, act }: MeetingCardProps) {
  const title = useId();
  const base = useScreenBase();
  const reason = reasonText(meeting.state, meeting.reason);
  const fix = fixText(meeting.reason, slug);
  const missedButOn = stillRunning(meeting, now);
  const acts = missedButOn
    ? (['join_by_hand'] as const)
    : [...(ACTS[meeting.state] ?? []), ...(meeting.can_take_last_call ? (['last_call'] as const) : [])];
  return (
    <li className="meeting" data-meeting={meeting.id} data-state={meeting.state} aria-labelledby={title}>
      <p className="meeting-h" id={title}>
        <time dateTime={meeting.starts_at}>{when(meeting.starts_at)}</time>
        <strong>{platformText(meeting.platform)}</strong>
        <span className="small muted">{wayText(meeting)}</span>
      </p>
      <div className="meeting-state">
        <StatusLine still tone={TONES[meeting.state] ?? 'info'}>
          {stateText(meeting.state)}
          {reason ? `: ${reason}` : null}
        </StatusLine>
      </div>
      {fix ? (
        <p className="small" data-fix>
          {fix}
        </p>
      ) : null}
      {fix && fixCommand(meeting.reason) ? <AtATerminal command={fixCommand(meeting.reason)} /> : null}
      {meeting.goes_in ? <MeetingWayIn goesIn={meeting.goes_in} /> : null}
      {meeting.missing !== undefined && meeting.missing.length > 0 ? (
        <div className="small" data-missing>
          <p>The receptionist is not ready for it:</p>
          <ul>
            {meeting.missing.map(({ piece, says, fix: command }) => (
              <li key={piece}>
                {says} {READY_PLACES[piece] ?? ''}
                {READY_AT_A_TERMINAL.has(piece) || !Object.hasOwn(READY_PLACES, piece) ? (
                  <AtATerminal command={command.replace(/^Run /, '').replace(/\.$/, '')} />
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {meeting.reason === 'imported' ? (
        <p className="small muted">You made it for a chat you imported; Cardea was not in it.</p>
      ) : meeting.reason === 'started_here' ? (
        <p className="small muted">You started it on this computer; nobody joined the call for you.</p>
      ) : meeting.from_panel ? (
        <p className="small muted">It was sent in from a Google Meet panel.</p>
      ) : meeting.origin === 'operator' ? (
        <p className="small muted">You had it joined by hand.</p>
      ) : null}
      <MeetingText untrusted={untrusted} at={`meetings[${index}]`} own={meeting.reason === 'started_here'} />
      {meeting.state === 'held' ? <p className="small">{timeLeft(meeting.starts_at, now)}.</p> : null}
      {missedButOn ? (
        <p className="small">It is still going on. Its link was deleted when it was missed, so paste it to join.</p>
      ) : null}
      {meeting.state === 'in_meeting' ? (
        <p className="small">
          <Link href="/live">Follow it live</Link>
        </p>
      ) : null}
      {/* A past meeting has its own page: what was decided and who does what (PANT-3659). */}
      {COVERABLE.includes(meeting.state) ? null : (
        <p className="small">
          <Link href={meetingPagePath(meeting.id)} data-meeting-page aria-describedby={title}>
            Notes and actions
          </Link>
        </p>
      )}
      {COVERABLE.includes(meeting.state) ? (
        <MeetingStance slug={slug} of={{ id: meeting.id }} label="In this meeting" />
      ) : null}
      {COVERABLE.includes(meeting.state) ? <MeetingCover slug={slug} id={meeting.id} /> : null}
      {COVERABLE.includes(meeting.state) ? <MeetingCompanion slug={slug} id={meeting.id} /> : null}
      <div className="meeting-actions">
        {acts.map((what) => (
          <Button
            key={what}
            data-act={what}
            variant={
              what === 'release' || what === 'join_by_hand' ? 'primary' : what === 'leave' ? 'danger' : 'secondary'
            }
            aria-disabled={busy}
            aria-describedby={title}
            onClick={() => {
              if (!busy) act(what, meeting);
            }}
          >
            {LABELS[what]}
          </Button>
        ))}
        {/* The call screen, for a meeting coming up or under way (s24-screen-shell). */}
        {COVERABLE.includes(meeting.state) ? (
          <Button variant="secondary" data-call-screen onClick={() => openCallScreen(base, slug, meeting.id)}>
            Call screen
          </Button>
        ) : null}
        <Details slug={slug} id={meeting.id} />
      </div>
    </li>
  );
}
