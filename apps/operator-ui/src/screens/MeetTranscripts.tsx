// Google Meet's own transcripts, on the Google card (PANT-4313, s45-meet-after): one right more, asked for by itself. A
// no at Google leaves the calendar as it is. Whether the Google plan has transcripts nobody here knows: Google's own
// answer tells, so the page says what to expect and claims nothing.
import { useState } from 'react';
import { Link } from 'wouter';
import type { GoogleState } from '../api/person';
import { atDoor } from '../api/place';
import { useReceptionists } from '../app/receptionists';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { MEETING_WAYS_PATH } from './Settings';
import { useStep } from './step';

export function MeetTranscripts({
  state,
  chosen,
  registered,
  goTo,
  onChanged,
}: {
  state: GoogleState;
  /** The receptionists ticked above. */
  chosen: readonly string[];
  registered: boolean;
  goTo(url: string): void;
  onChanged(): Promise<void>;
}) {
  const { person } = useServices();
  const { nameOf } = useReceptionists();
  const { busy, problem, run } = useStep();
  const [removed, setRemoved] = useState(false);
  const { read, auto, steps } = state.transcripts;
  const using = state.receptionists.filter((one) => one.transcripts);
  const unasked = using.filter((one) => !one.transcripts_in_order);
  const ask = (right: { read: readonly string[] } | 'auto') =>
    run(async () => goTo((await person.askMeetRight(right, registered)).consent_url));
  const stop = () =>
    run(async () => {
      await person.removeMeetTranscripts();
      setRemoved(true);
      await onChanged();
    });
  return (
    <section aria-labelledby="meet-transcripts" data-transcripts={read ? 'on' : 'off'}>
      <h3 id="meet-transcripts">Google Meet's own transcripts</h3>
      <p className="small">
        When your receptionist could not hear a meeting, Cardea can fetch the transcript Google wrote of it, with who
        said what. This is one right of its own: say no, and the calendar goes on as before.
      </p>
      <p className="small muted">
        Google writes one only in some paid Workspace plans, and only when somebody in the meeting turns on
        transcription, or you have Google do it by itself. Cardea learns from Google's answer whether your plan has it,
        and tells you. Your receptionist hears meetings itself either way.
      </p>
      {read ? (
        <StatusLine tone="ok" still>
          {using.length > 0
            ? `Cardea may read them, for ${using.map((one) => nameOf(one.slug)).join(', ')}.`
            : 'Cardea may read them, but no receptionist does yet.'}
        </StatusLine>
      ) : (
        <ol className="connect-steps">
          {steps.map((step) => (
            <li key={step.text}>
              {step.url ? (
                <a href={step.url} target="_blank" rel="noopener noreferrer">
                  {step.text}
                </a>
              ) : (
                step.text
              )}
            </li>
          ))}
        </ol>
      )}
      {unasked.length > 0 ? (
        <StatusLine tone="warn" still>
          One step is left for {unasked.map((one) => nameOf(one.slug)).join(', ')}: put the service's own transcript
          into the order of Google Meet, under <Link href={MEETING_WAYS_PATH}>Ways into your meetings</Link>.
        </StatusLine>
      ) : null}
      {removed && !read ? (
        <StatusLine tone="ok" still>
          Cardea reads no transcripts at Google any more, and the calendar goes on. Google still lists the permission
          until you remove Google.
        </StatusLine>
      ) : null}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      <div className="actions start">
        {atDoor() ? null : (
          <>
            <Button variant="secondary" onClick={() => ask({ read: chosen })} disabled={busy || chosen.length === 0}>
              {read ? 'Give the right again, for the ticked ones' : 'Let Cardea read meeting transcripts'}
            </Button>
            {read && !auto ? (
              <Button variant="secondary" onClick={() => ask('auto')} disabled={busy}>
                Let Cardea have Google write them by itself
              </Button>
            ) : null}
          </>
        )}
        {read || auto ? (
          <Button variant="secondary" onClick={stop} disabled={busy}>
            Stop reading transcripts
          </Button>
        ) : null}
      </div>
      {read ? (
        <p className="small muted">
          {auto
            ? "Google can write one by itself: switch it on in a coming meeting's details. Each time waits for your yes."
            : 'Having Google write them by itself is another right. After it, each meeting still waits for your yes.'}
        </p>
      ) : null}
    </section>
  );
}
