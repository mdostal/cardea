// One past meeting on a page of its own (PANT-3659, s29-meetings-page): when it was and what the invitation
// called it, then its notes in the order they are read (summary, decisions, action items to tick, topics),
// Copy, and the transcript. The notes and the transcript are the recorded call the meeting was held in
// (`meetings.show` gives its `call_id`); ticks go through `calls.items.tick`, so they are kept by the service
// and show the same after a reload and on another device. Every word from the meeting is marked text.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'wouter';
import type { StreamEvent } from '../api/events';
import type { CallRecord, MeetingRecord, Untrusted } from '../api/operations';
import { useServices } from '../app/services';
import { StatusLine } from '../components/StatusLine';
import { Transcript } from '../components/Transcript';
import { NotesPanel } from '../records/Notes';
import { isAudible, PlayableTranscript } from '../records/PlayableTranscript';
import { when } from '../records/text';
import { turnEvents } from '../records/turns';
import { MeetingCapture } from './MeetingCapture';
import { MeetingRecords } from './MeetingRecords';
import { MeetingText } from './MeetingText';
import { byPhone, NOBODY_NAMED, platformText, refusal } from './text';

/** The address of a meeting's page; `/meetings/<id>` alone still opens it in the list. */
export const meetingPagePath = (id: string) => `/meetings/${encodeURIComponent(id)}/notes`;

type Shown = { meeting: MeetingRecord; untrusted: Untrusted };

type Turns =
  | { kind: 'loading' }
  | { kind: 'none' }
  | { kind: 'withheld' }
  | { kind: 'turns'; call: CallRecord; turns: StreamEvent[] };

function MeetingTranscript({ slug, callId, phone }: { slug: string; callId: string; phone: boolean }) {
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
        setTurns(events.length > 0 || isAudible(call) ? { kind: 'turns', call, turns: events } : { kind: 'none' });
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
      {turns.kind === 'turns' && phone ? <p className="small muted">{NOBODY_NAMED}</p> : null}
      {turns.kind !== 'turns' ? null : isAudible(turns.call) ? (
        <PlayableTranscript slug={slug} call={turns.call} turns={turns.turns} />
      ) : (
        <Transcript events={turns.turns} />
      )}
    </section>
  );
}

/** How often, and how many times, a meeting that just stopped is read again until its record is there. */
const RECORD_MS = 1000;
const RECORD_TRIES = 30;

/** Where a meeting was: its platform, or this computer for one started here (PANT-3740). */
const placeOf = (meeting: MeetingRecord) =>
  meeting.reason === 'started_here' ? 'on this computer' : platformText(meeting.platform);

export function MeetingPage({ slug, id }: { slug: string; id: string }) {
  const { client } = useServices();
  const [shown, setShown] = useState<Shown | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [after, setAfter] = useState<'recording' | 'nothing' | null>(null);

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

  // A capture that stopped becomes the meeting's record a moment later; the page then turns into its notes.
  const stopped = useCallback((heard: number) => setAfter(heard > 0 ? 'recording' : 'nothing'), []);
  useEffect(() => {
    if (after !== 'recording') return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let left = RECORD_TRIES;
    const read = async () => {
      const result = await client.call('meetings.show', { slug, id }).catch(() => undefined);
      if (!live) return;
      if (result?.kind === 'done' && result.data.meeting.call_id) {
        setShown({ meeting: result.data.meeting, untrusted: result.untrusted });
        return setAfter(null);
      }
      left -= 1;
      if (left > 0) timer = setTimeout(() => void read(), RECORD_MS);
      else setAfter(null);
    };
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [after, client, slug, id]);

  const meeting = shown?.meeting;
  const callId = meeting?.call_id ?? null;
  const heading = meeting ? `Meeting, ${when(meeting.starts_at)}, ${placeOf(meeting)}` : '';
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
            <time dateTime={meeting.starts_at}>{when(meeting.starts_at)}</time>, {placeOf(meeting)}
          </h2>
          <MeetingText untrusted={shown.untrusted} at="meeting" own={meeting.reason === 'started_here'} />
          <MeetingRecords slug={slug} meeting={meeting} />
          {callId ? (
            <>
              <NotesPanel key={`notes:${slug}:${callId}`} slug={slug} id={callId} copy={{ heading }} meeting />
              <MeetingTranscript
                key={`turns:${slug}:${callId}`}
                slug={slug}
                callId={callId}
                phone={byPhone(meeting.joiner)}
              />
            </>
          ) : meeting.reason === 'started_here' ? (
            <>
              {after === 'recording' ? (
                <StatusLine tone="info">Stopped. The notes are being written.</StatusLine>
              ) : null}
              {after === 'nothing' ? (
                <StatusLine tone="warn">Stopped. Nothing was heard, so there are no notes.</StatusLine>
              ) : null}
              <MeetingCapture slug={slug} id={id} startedHere onStopped={stopped} />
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
