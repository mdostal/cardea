// Cover for me, ask first (s19-ask-first) on the live panel: the ask a meeting you are late for sends
// before it stands in ("2 people are waiting. I start at 10:05."), with its answers, and where it stands
// after. Numbers and enums from `meeting.cover` events only: the meeting's title is not on the stream.
// An answer is `meetings.cover.reply`, the same operation as the CLI, API, MCP and a push.
import { useState } from 'react';
import type { StreamEvent } from '../api/events';
import type { CoverReply } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { refusal } from '../meetings/text';

const ANSWERS: readonly { answer: CoverReply; label: string }[] = [
  { answer: 'start_now', label: 'Start now' },
  { answer: 'wait_5', label: 'Wait 5 more' },
  { answer: 'notes_only', label: 'Notes only' },
  { answer: 'cancel', label: 'Cancel' },
];

const STOPPED: Record<string, string> = {
  no_answer: 'Standing in for you: nobody answered by the time it gave.',
  start_now: 'Standing in for you, as you asked.',
  said_late: 'Standing in for you: you said you were running late.',
  notes_only: 'Taking notes only, as you asked.',
  said_wait: 'Taking notes only: you said to wait for you.',
  cancel: 'It told the meeting you cannot make it, and left.',
  room_stop: 'Taking notes only: somebody in the meeting asked it to stop hosting.',
};

/** "10:05" in the browser's own time. */
function at(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export interface CoverAskProps {
  slug: string;
  meetingId: string;
  events: readonly StreamEvent[];
}

export function CoverAsk({ slug, meetingId, events }: CoverAskProps) {
  const { client } = useServices();
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const last = events.findLast(({ type, meetingId: id }) => type === 'meeting.cover' && id === meetingId);
  if (last === undefined) return null;
  const { step, waiting, startsAtMs, waitsLeft, why } = last.data;
  const starts = typeof startsAtMs === 'number' ? at(startsAtMs) : null;

  if (step === 'started' || step === 'stopped') {
    return (
      <div className="meeting-cover-ask" data-cover-step={String(step)}>
        <StatusLine tone="info">{STOPPED[String(why)] ?? 'Cover for me has decided.'}</StatusLine>
      </div>
    );
  }

  const reply = async (answer: CoverReply) => {
    if (busy) return;
    setBusy(true);
    setSaid(null);
    try {
      await client.call('meetings.cover.reply', { slug, id: meetingId, answer });
    } catch (error) {
      setSaid(refusal(error));
    } finally {
      setBusy(false);
    }
  };
  const count = typeof waiting === 'number' ? waiting : 0;
  const who = count === 1 ? '1 person is waiting.' : `${count} people are waiting.`;
  const offered = ANSWERS.filter(
    ({ answer }) => answer !== 'wait_5' || (typeof waitsLeft === 'number' && waitsLeft > 0),
  );
  return (
    <fieldset className="meeting-cover-ask" aria-label="Cover for me" data-cover-step={String(step)}>
      <StatusLine tone="warn" still>
        {step === 'asked' ? `${who} ` : null}
        {starts ? `I start at ${starts}.` : null}
      </StatusLine>
      <div className="meeting-actions">
        {offered.map(({ answer, label }) => (
          <Button
            key={answer}
            variant={answer === 'cancel' ? 'danger' : answer === 'start_now' ? 'primary' : 'secondary'}
            aria-disabled={busy}
            onClick={() => reply(answer)}
          >
            {label}
          </Button>
        ))}
      </div>
      {said ? <StatusLine tone="warn">{said}</StatusLine> : null}
    </fieldset>
  );
}
