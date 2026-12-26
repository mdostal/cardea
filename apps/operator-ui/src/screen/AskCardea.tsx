// Asking Cardea on the call screen (s24-ask-cardea): the operator types a question, `screen.ask` takes it without
// waiting, the stream's `screen.ask` shows "Thinking…" at once and `screen.answer` brings one answer that names the
// lines and entries it came from. One question at a time per call; a refusal shows the service's message. The answer
// is for the operator only: there is no "say this" button, and nothing here reaches the room or the chat.
// The question and the answer are text kept apart from the data and go through `UntrustedText` only.
import { type FormEvent, useMemo, useState } from 'react';
import { OperationError } from '../api/client';
import type { StreamEvent } from '../api/events';
import type { ScreenShow, Untrusted } from '../api/operations';
import { useServices } from '../app/services';
import { UntrustedText } from '../components/UntrustedText';
import { asksOf, entriesText, type ScreenAsked } from './asks';
import { linesText } from './points';

/** The service's own cap on a question (QUESTION_MAX_CHARS). */
export const QUESTION_MAX = 500;

function AskRow({ ask }: { ask: ScreenAsked }) {
  const from = [ask.lines.length > 0 ? linesText(ask.lines) : '', entriesText(ask.entries)]
    .filter((part) => part !== '')
    .join('; ');
  return (
    <li data-ask={ask.id} data-state={ask.state}>
      {ask.question ? (
        <UntrustedText text={ask.question.text} source="operator" truncated={ask.question.truncated} label="You" />
      ) : null}
      {ask.state === 'thinking' ? (
        <p className="small muted">Thinking…</p>
      ) : ask.answer ? (
        <UntrustedText text={ask.answer.text} source="companion_note" truncated={ask.answer.truncated} label="Cardea" />
      ) : null}
      {from !== '' ? <span className="small muted">From {from}</span> : null}
    </li>
  );
}

export function AskCardea({
  slug,
  id,
  events,
  shown,
}: {
  slug: string;
  id: string;
  events: readonly StreamEvent[];
  shown: { data: ScreenShow; untrusted: Untrusted } | null;
}) {
  const { client } = useServices();
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const asks = useMemo(() => asksOf(events, id, shown), [events, id, shown]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const question = draft.trim();
    if (question === '' || sending) return;
    setSending(true);
    setProblem(null);
    try {
      const answer = await client.call('screen.ask', { slug, id, question, wait: false });
      if (answer.kind === 'done') setDraft('');
    } catch (error) {
      setProblem(error instanceof OperationError && error.message ? error.message : 'The question could not be sent.');
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="ask-cardea">
      <form onSubmit={submit} aria-label="Ask Cardea">
        <label htmlFor="ask-cardea-question">Ask Cardea about this call</label>
        <input
          id="ask-cardea-question"
          className="input"
          value={draft}
          maxLength={QUESTION_MAX}
          onChange={(change) => setDraft(change.target.value)}
        />{' '}
        <button type="submit" className="btn btn-secondary" disabled={sending || draft.trim() === ''}>
          Ask
        </button>
      </form>
      {problem ? (
        <p className="small" role="alert">
          {problem}
        </p>
      ) : null}
      {asks.length > 0 ? (
        <ul className="screen-asks" aria-label="Questions to Cardea">
          {asks.map((ask) => (
            <AskRow key={ask.id} ask={ask} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
