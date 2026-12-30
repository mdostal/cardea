// "Start a meeting" (PANT-3740): a meeting that starts now, heard from this computer, with no calendar and no
// bot in the room. The form says what is opened and that everyone was told, and its button is the confirmation
// the capture asks for (D97); without how everyone was told, a meeting cannot be started, only voice notes.
// While one runs, this card is the way back to it.
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import type { CaptureNotice, CaptureTracks, MeetingRow } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { NOTICES } from './MeetingCapture';
import { meetingPagePath } from './MeetingPage';
import { refusal } from './text';

/** A meeting started here longer ago than this is not looked at for one still running. */
const LOOKED_BACK_MS = 12 * 60 * 60_000;

/** The line to say or post; the server's own (`CAPTURE_NOTICE_LINE`), held together by a contract test. */
export const START_NOTICE_LINE =
  'Heads up: I am taking notes of this meeting on my own computer with Cardea, an AI note-taker that transcribes what is said. Tell me if you would rather I did not, and I will stop.';

/** The same line when the sound is kept (`CAPTURE_SOUND_NOTICE_LINE`), held together by the same test. */
export const START_SOUND_NOTICE_LINE =
  'Heads up: I am recording the sound of this meeting on my own computer and taking notes with Cardea, an AI note-taker that transcribes what is said. Tell me if you would rather I did not, and I will stop and delete the sound.';

export function StartMeeting({
  slug,
  meetings,
  sound = false,
}: {
  slug: string;
  meetings: readonly MeetingRow[] | null;
  /** The sound is kept too: the line to give says so, and a start says which line was shown. */
  sound?: boolean;
}) {
  const { client } = useServices();
  const [, go] = useLocation();
  const id = useId();
  const [tracks, setTracks] = useState<CaptureTracks>('room_and_mic');
  const [notice, setNotice] = useState<CaptureNotice | null>(null);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  // A meeting made for a start that was then refused is used again, not left behind empty.
  const made = useRef<string | null>(null);

  // One capture runs at a time in practice: the newest meeting started here says whether it still does.
  const newest = (meetings ?? [])
    .filter(({ reason, starts_at }) => reason === 'started_here' && Date.now() - Date.parse(starts_at) < LOOKED_BACK_MS)
    .sort((a, b) => Date.parse(b.starts_at) - Date.parse(a.starts_at))[0]?.id;
  useEffect(() => {
    let live = true;
    setRunning(null);
    if (newest === undefined) return;
    client.call('meetings.capture.status', { slug, id: newest, limit: 0 }).then(
      (result) => live && result.kind === 'done' && setRunning(result.data.capturing ? newest : null),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, slug, newest]);

  const missing = tracks === 'room_and_mic' && notice === null;
  const start = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || missing) return;
    setBusy(true);
    setProblem(null);
    try {
      if (made.current === null) {
        const result = await client.call('meetings.start', { slug, title: title.trim() });
        if (result.kind !== 'done') return;
        made.current = result.data.id;
      }
      const meeting = made.current;
      await client.call(
        'meetings.capture.start',
        { slug, id: meeting, tracks, ...(tracks === 'room_and_mic' && notice ? { notice } : {}), sound },
        { confirm: async () => true },
      );
      go(meetingPagePath(meeting));
    } catch (error) {
      setProblem(refusal(error, 'The meeting did not start. Nothing was opened.'));
    } finally {
      setBusy(false);
    }
  };

  if (running !== null) {
    return (
      <section className="card start-meeting" aria-labelledby={`${id}-title`}>
        <h2 id={`${id}-title`}>A meeting is being written down</h2>
        <p>
          <Link className="btn btn-primary" href={meetingPagePath(running)}>
            Open it
          </Link>
        </p>
      </section>
    );
  }
  return (
    <form className="card start-meeting" aria-labelledby={`${id}-title`} autoComplete="off" onSubmit={start}>
      <h2 id={`${id}-title`}>Start a meeting</h2>
      <p className="muted">
        Cardea listens on this computer and writes the notes when you stop. Nobody joins the call.{' '}
        {sound ? 'The sound is kept too.' : 'The sound is not kept.'}
      </p>
      <label className="lbl" htmlFor={`${id}-name`}>
        Name (optional)
      </label>
      <input
        id={`${id}-name`}
        className="field"
        maxLength={200}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
      />
      <fieldset>
        <legend className="lbl">What to listen to</legend>
        <label className="start-choice">
          <input
            type="radio"
            name={`${id}-tracks`}
            checked={tracks === 'room_and_mic'}
            onChange={() => setTracks('room_and_mic')}
          />{' '}
          Everyone: what this computer plays, and my microphone
        </label>
        <label className="start-choice">
          <input type="radio" name={`${id}-tracks`} checked={tracks === 'mic'} onChange={() => setTracks('mic')} /> Only
          me: my own voice notes
        </label>
      </fieldset>
      {tracks === 'room_and_mic' ? (
        <fieldset>
          <legend className="lbl">Tell everyone first</legend>
          <p className="start-line">{sound ? START_SOUND_NOTICE_LINE : START_NOTICE_LINE}</p>
          {(Object.keys(NOTICES) as CaptureNotice[]).map((value) => (
            <label key={value} className="start-choice">
              <input type="radio" name={`${id}-notice`} checked={notice === value} onChange={() => setNotice(value)} />{' '}
              {NOTICES[value]}
            </label>
          ))}
          <p className="small muted">Wear headphones, or your microphone hears the others a second time.</p>
        </fieldset>
      ) : null}
      <Button type="submit" variant="primary" aria-disabled={busy || missing}>
        {busy ? 'Starting…' : 'Start'}
      </Button>
      {missing ? <p className="small muted">Choose how you told everyone to start.</p> : null}
      {problem ? <StatusLine tone="warn">{problem}</StatusLine> : null}
    </form>
  );
}
