// One past meeting on a page of its own (PANT-3659, s29-meetings-page): when it was and what the invitation
// called it, then its notes in the order they are read (summary, decisions, action items to tick, topics),
// Copy, and the transcript. The notes and the transcript are the recorded call the meeting was held in
// (`meetings.show` gives its `call_id`); ticks go through `calls.items.tick`, so they are kept by the service
// and show the same after a reload and on another device. Every word from the meeting is marked text.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import type { StreamEvent } from '../api/events';
import type { MeetingRecord, Untrusted } from '../api/operations';
import { useServices } from '../app/services';
import { StatusLine } from '../components/StatusLine';
import { Transcript } from '../components/Transcript';
import { NotesPanel } from '../records/Notes';
import { when } from '../records/text';
import { turnEvents } from '../records/turns';
import { MeetingText } from './MeetingText';
import { platformText, refusal } from './text';

/** The address of a meeting's page; `/meetings/<id>` alone still opens it in the list. */
export const meetingPagePath = (id: string) => `/meetings/${encodeURIComponent(id)}/notes`;

type Shown = { meeting: MeetingRecord; untrusted: Untrusted };

type Turns = { kind: 'loading' } | { kind: 'none' } | { kind: 'withheld' } | { kind: 'turns'; turns: StreamEvent[] };

function MeetingTranscript({ slug, callId }: { slug: string; callId: string }) {
  const { client } = useServices();
  const [turns, setTurns] = useState<Turns>({ kind: 'loading' });
  useEffect(() => {
    let live = true;
    client.call('calls.show', { slug, id: callId }).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        const { call } = result.data;
        if (call.sensitive_withheld) return setTurns({ kind: 'withheld' });
        const events = turnEvents(call, result.untrusted);
        setTurns(events.length > 0 ? { kind: 'turns', turns: events } : { kind: 'none' });
      },
      () => live && setTurns({ kind: 'withheld' }),
    );
    return () => {
      live = false;
    };
  }, [client, slug, callId]);
  return (
    <section aria-labelledby="meeting-transcript" className="meeting-transcript">
      <h2 id="meeting-transcript">Transcript</h2>
      {turns.kind === 'loading' ? <p className="muted">Loading the transcript…</p> : null}
      {turns.kind === 'none' ? <p className="muted">No transcript was stored for this meeting.</p> : null}
      {turns.kind === 'withheld' ? (
        <p className="muted">The transcript is not shown to this sign-in. It needs access to sensitive records.</p>
      ) : null}
      {turns.kind === 'turns' ? <Transcript events={turns.turns} /> : null}
    </section>
  );
}

export function MeetingPage({ slug, id }: { slug: string; id: string }) {
  const { client } = useServices();
  const [shown, setShown] = useState<Shown | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setShown(null);
    setProblem(null);
    client.call('meetings.show', { slug, id }).then(
      (result) => {
        if (live && result.kind === 'done') setShown({ meeting: result.data.meeting, untrusted: result.untrusted });
      },
      (error) => live && setProblem(refusal(error, 'This meeting is not available now.')),
    );
    return () => {
      live = false;
    };
  }, [client, slug, id]);

  const meeting = shown?.meeting;
  const callId = meeting?.call_id ?? null;
  const heading = meeting ? `Meeting, ${when(meeting.starts_at)}, ${platformText(meeting.platform)}` : '';
  return (
    <article className="meeting-page" aria-labelledby="meeting-page-title">
      <p className="small">
        <Link href="/meetings">All meetings</Link>
      </p>
      {problem ? <StatusLine tone="warn">{problem}</StatusLine> : null}
      {!shown && !problem ? <p className="muted">Loading the meeting…</p> : null}
      {meeting && shown ? (
        <>
          <h2 id="meeting-page-title">
            <time dateTime={meeting.starts_at}>{when(meeting.starts_at)}</time>, {platformText(meeting.platform)}
          </h2>
          <MeetingText untrusted={shown.untrusted} at="meeting" />
          {callId ? (
            <>
              <NotesPanel key={`notes:${slug}:${callId}`} slug={slug} id={callId} copy={{ heading }} />
              <MeetingTranscript key={`turns:${slug}:${callId}`} slug={slug} callId={callId} />
            </>
          ) : (
            <p>
              There are no notes for this meeting: Cardea was not in it, or it has not been held yet. Notes come from a
              meeting Cardea joined or captured.
            </p>
          )}
        </>
      ) : null}
    </article>
  );
}
