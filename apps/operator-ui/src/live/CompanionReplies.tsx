// The operator answers the internal assistant sitting in, privately (s18-operator-replies): stay quiet, more,
// less, useful, not useful, ask about a topic, or one line to say in the room. Each is the same operation as the
// CLI, the API and the verified Slack DM (`meetings.companion.reply`, `.ask`, `.say`). What became of the latest
// reply comes from `companion.state` events with step `reply`: enums and numbers only, never the reply's text.
// After "stay quiet" the panel says so and offers nothing more: nothing is noted or said for the rest of the call.
import { type FormEvent, useId, useState } from 'react';
import type { StreamEvent } from '../api/events';
import type { CompanionReadyReply } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { refusal } from '../meetings/text';

const READY: readonly { reply: CompanionReadyReply; label: string }[] = [
  { reply: 'read', label: 'Mark latest note read' },
  { reply: 'decline', label: 'Decline pending line' },
  { reply: 'more', label: 'More' },
  { reply: 'less', label: 'Less' },
  { reply: 'useful', label: 'Useful' },
  { reply: 'not_useful', label: 'Not useful' },
];

const DONE: Record<string, string> = {
  read: 'Latest note marked as read.',
  decline: 'Room line declined.',
  more: 'More notes, within the set range.',
  less: 'Fewer notes, within the set range.',
  useful: 'Counted as useful.',
  not_useful: 'Counted as not useful.',
  ask_about: 'It will ask the room about that.',
  say: 'Said in the room.',
};

const WHY: Record<string, string> = {
  protected: 'A reply never changes rules, permissions, knowledge levels or settings.',
  quiet: 'It stays quiet for the rest of this call.',
  not_understood: 'That reply was not understood.',
  not_listening: 'It is not listening in this meeting.',
  line_refused: 'That line cannot be said.',
  other_user: 'Somebody else sent a reply in Slack; it was ignored.',
  not_dm: 'A reply outside your verified Slack direct message was ignored.',
  meeting_chat: 'A reply in the meeting chat was ignored.',
};

export interface CompanionRepliesProps {
  slug: string;
  meetingId: string;
  events: readonly StreamEvent[];
}

export function CompanionReplies({ slug, meetingId, events }: CompanionRepliesProps) {
  const { client } = useServices();
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [topic, setTopic] = useState('');
  const [line, setLine] = useState('');

  const replies = events.filter(
    (e) => e.type === 'companion.state' && e.meetingId === meetingId && e.data.step === 'reply',
  );
  const quiet = replies.some((e) => e.data.reply === 'stay_quiet' && e.data.result === 'applied');
  const last = replies.at(-1);
  const latest = (type: string) => events.filter((e) => e.meetingId === meetingId && e.type === type).at(-1);
  const note = latest('companion.note');
  const unread =
    note &&
    !replies.some((e) => e.data.reply === 'read' && e.data.result === 'applied' && e.data.noteId === note.data.noteId);
  const pending = latest('companion.room_line')?.data.state === 'pending';
  const available = READY.filter(({ reply }) => (reply !== 'read' || unread) && (reply !== 'decline' || pending));

  const send = async (call: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true);
    setSaid(null);
    try {
      await call();
      return true;
    } catch (error) {
      setSaid(refusal(error));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const ready = (reply: CompanionReadyReply) =>
    send(() => client.call('meetings.companion.reply', { slug, id: meetingId, reply }));
  const ask = async (event: FormEvent) => {
    event.preventDefault();
    if (topic.trim() === '') return;
    if (await send(() => client.call('meetings.companion.reply.ask', { slug, id: meetingId, topic }))) setTopic('');
  };
  const say = async (event: FormEvent) => {
    event.preventDefault();
    if (line.trim() === '') return;
    if (await send(() => client.call('meetings.companion.reply.say', { slug, id: meetingId, line }))) setLine('');
  };

  if (quiet) {
    return (
      <div className="meeting-companion-replies" data-companion-quiet="true">
        <StatusLine tone="info" still>
          Staying quiet: no more notes and nothing said in the room for the rest of this call.
        </StatusLine>
      </div>
    );
  }

  const status =
    last === undefined
      ? null
      : last.data.result === 'applied'
        ? (DONE[String(last.data.reply)] ?? null)
        : (WHY[String(last.data.reason)] ?? 'That reply changed nothing.');

  return (
    <fieldset className="meeting-companion-replies" aria-label="Your assistant" data-companion-quiet="false">
      <div className="meeting-actions">
        <Button variant="danger" aria-disabled={busy} onClick={() => ready('stay_quiet')}>
          Stay quiet
        </Button>
        {available.map(({ reply, label }) => (
          <Button key={reply} variant="secondary" aria-disabled={busy} onClick={() => ready(reply)}>
            {label}
          </Button>
        ))}
      </div>
      <form className="meeting-actions" onSubmit={ask}>
        <label htmlFor={`${id}-topic`}>Ask about</label>
        <input id={`${id}-topic`} value={topic} maxLength={200} onChange={(e) => setTopic(e.target.value)} />
        <Button type="submit" variant="secondary" aria-disabled={busy}>
          Ask
        </Button>
      </form>
      <form className="meeting-actions" onSubmit={say}>
        <label htmlFor={`${id}-line`}>Say</label>
        <input id={`${id}-line`} value={line} maxLength={500} onChange={(e) => setLine(e.target.value)} />
        <Button type="submit" variant="secondary" aria-disabled={busy}>
          Say
        </Button>
      </form>
      {status ? <StatusLine tone={last?.data.result === 'applied' ? 'info' : 'warn'}>{status}</StatusLine> : null}
      {said ? <StatusLine tone="warn">{said}</StatusLine> : null}
    </fieldset>
  );
}
