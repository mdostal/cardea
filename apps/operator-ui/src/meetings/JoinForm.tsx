// "Join a meeting": the receptionist walks into a meeting now, by a link or by a number and its digits.
// Both are typed into one field, sent once and forgotten: the field is emptied whatever the answer is,
// and neither reaches the address bar or any storage.
import { type FormEvent, forwardRef, useId, useRef, useState } from 'react';
import { OperationError } from '../api/client';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { NOT_A_WAY_IN, refusal, stateText } from './text';
import { useAsk } from './useAsk';

type Result = { tone: 'ok' | 'warn'; text: string };

export const JoinForm = forwardRef<HTMLInputElement, { slug: string; onJoined(): void }>(function JoinForm(
  { slug, onJoined },
  ref,
) {
  const { client } = useServices();
  const id = useId();
  const [wayIn, setWayIn] = useState('');
  const [onlyNotes, setOnlyNotes] = useState(false);
  const [lastCall, setLastCall] = useState(false);
  const [there, setThere] = useState(true);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [result, setResult] = useState<Result | null>(null);
  const { ask, sheet } = useAsk();

  const join = async (event: FormEvent) => {
    event.preventDefault();
    const given = wayIn.trim();
    if (running.current || given === '') return;
    running.current = true;
    setBusy(true);
    setResult(null);
    const confirm = ask({
      title: 'Join this meeting now?',
      detail: onlyNotes
        ? 'Cardea goes in, says that it takes notes, and stays quiet until the others have left.'
        : there
          ? 'Cardea goes in, says its opening line and leaves the talking to you.'
          : 'Cardea goes in, says its opening line and talks to whoever is there.',
      action: 'Join',
    });
    try {
      const answer = await client.call(
        'meetings.join',
        {
          slug,
          way_in: given,
          operator_there: there ? 'yes' : 'no',
          ...(onlyNotes ? { notes: true } : {}),
          ...(lastCall ? { last_call: true } : {}),
        },
        { confirm },
      );
      if (answer.kind === 'done') {
        setResult({ tone: 'ok', text: `${stateText(answer.data.state)}.` });
        // The next meeting is asked about again.
        setOnlyNotes(false);
        setLastCall(false);
        setThere(true);
      }
      setWayIn('');
      onJoined();
    } catch (error) {
      // Not confirmed: nothing was sent to be joined, and the text is still the operator's to correct.
      if (error instanceof OperationError && error.code === 'confirm_declined') return;
      setWayIn('');
      setResult({ tone: 'warn', text: refusal(error, undefined, NOT_A_WAY_IN) });
      onJoined();
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <form className="card meeting-join" aria-labelledby={`${id}-title`} autoComplete="off" onSubmit={join}>
      <h2 id={`${id}-title`}>Join a meeting</h2>
      <label className="lbl" htmlFor={`${id}-way`}>
        Meeting link, or number and digits
      </label>
      <input
        ref={ref}
        id={`${id}-way`}
        className="field"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        aria-describedby={`${id}-help`}
        value={wayIn}
        onChange={(event) => setWayIn(event.target.value)}
      />
      <p id={`${id}-help`} className="small muted">
        Such as +14155550100,,0000000000# for a number. It is used once and not kept on this page.
      </p>
      <label className="row">
        <input
          type="checkbox"
          checked={there}
          aria-describedby={`${id}-there`}
          onChange={(event) => setThere(event.target.checked)}
        />
        I will be there myself
      </label>
      <p id={`${id}-there`} className="small muted">
        Then it leaves the talking to you and answers when it is called by name.
      </p>
      <label className="row">
        <input
          type="checkbox"
          checked={onlyNotes}
          aria-describedby={`${id}-notes`}
          onChange={(event) => setOnlyNotes(event.target.checked)}
        />
        Only take notes
      </label>
      <p id={`${id}-notes`} className="small muted">
        It says that it takes notes, answers only to its name, and stays until the others have left.
      </p>
      <label className="row">
        <input
          type="checkbox"
          checked={lastCall}
          aria-describedby={`${id}-last`}
          onChange={(event) => setLastCall(event.target.checked)}
        />
        It may take my last phone call
      </label>
      <p id={`${id}-last`} className="small muted">
        Only for a number. Calling a meeting uses one of the calls your phone account holds at once. Without this,
        Cardea does not call when nobody could ring you any more; with it, whoever rings meanwhile gets no ring and you
        do not hear of them from Cardea.
      </p>
      <Button type="submit" aria-disabled={busy || wayIn.trim() === ''}>
        Join
      </Button>
      {result ? <StatusLine tone={result.tone}>{result.text}</StatusLine> : null}
      {sheet}
    </form>
  );
});
