// Which person in the meeting is the operator (PANT-4524). One tap on "This is me" is what the assistant goes by when
// a voice in the room tells it to be quiet: the page is signed in, a name on a tile anybody can type. The names are
// outside text and shown as text. The tap holds for this meeting, and the name is kept for the next one.
import { useState } from 'react';
import type { StreamEvent } from '../api/events';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { refusal } from '../meetings/text';
import { rosterOf } from '../screen/overview';

interface Sign {
  sign: 'confirmed' | 'likely' | 'unknown';
  n?: number;
  named: boolean;
  liftRefused?: boolean;
}

export interface WhichIsYouProps {
  slug: string;
  meetingId: string;
  events: readonly StreamEvent[];
}

export function WhichIsYou({ slug, meetingId, events }: WhichIsYouProps) {
  const { client } = useServices();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const latest = events.findLast((event) => event.type === 'meeting.people' && event.meetingId === meetingId);
  const me = latest?.data.operator as Sign | undefined;
  const people = rosterOf(events, meetingId, null)?.names ?? [];
  if (me === undefined || people.length === 0) return null;

  const tap = async (name: string) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await client.call('meetings.here', { slug, id: meetingId, name });
    } catch (error) {
      setProblem(refusal(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="which-is-you" data-sign={me.sign}>
      <p className="field-note">
        {me.sign === 'confirmed'
          ? 'It knows your voice in this meeting.'
          : me.sign === 'likely'
            ? 'It takes the person with your name for you. Tap to be sure.'
            : me.named
              ? 'It does not know which of these is you.'
              : 'Which of these is you? It does not know your name yet, so it cannot tell your voice from others.'}
      </p>
      <ul>
        {people.map((name, n) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two people may have one name
          <li key={`${n}-${name.text}`}>
            <span>{name.text}</span>
            {me.sign === 'confirmed' && me.n === n ? (
              <strong>You</strong>
            ) : name.truncated ? null : (
              <Button variant="secondary" aria-disabled={busy} onClick={() => void tap(name.text)}>
                This is me
              </Button>
            )}
          </li>
        ))}
      </ul>
      {me.liftRefused ? (
        <StatusLine tone="warn">
          A voice with your name asked it to speak again, and it stayed quiet because it could not be sure it was you.
          Tap This is me, or use Speak again above.
        </StatusLine>
      ) : null}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
    </div>
  );
}
