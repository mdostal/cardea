// "Where your meeting notes go" on the Settings screen (PANT-4251, s42-notes-to-me): the full notes of every meeting,
// to the operator only: their own mailbox, or a channel only they read. The page offers the connections that exist, so
// nobody types a key. Choosing one is approved here by the signed-in person; turning it off goes straight through.
import { useCallback, useEffect, useState } from 'react';
import { OperationError } from '../api/client';
import type { NotesToDestination, OperationOutput } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useNameOf } from '../app/receptionists';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { knownChannel } from '../live/text';

const keyOf = (d: NotesToDestination) => `${d.receptionist} ${d.connection}`;

export function NotesTo() {
  const { client } = useServices();
  const nameOf = useNameOf();
  const [state, setState] = useState<OperationOutput<'meetings.notes_to.show'> | null>(null);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState('');
  const [waiting, setWaiting] = useState<string | null>(null);
  const [said, setSaid] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      const result = await client.call('meetings.notes_to.show', {});
      if (result.kind === 'done') setState(result.data);
      setFailed(false);
    } catch (error) {
      // A person let in for some receptionists only does not choose for the whole install.
      if (!(error instanceof OperationError && error.status === 403)) setFailed(true);
    }
  }, [client]);
  useEffect(() => {
    void reload();
  }, [reload]);

  const inWords = (d: NotesToDestination) =>
    d.kind === 'email'
      ? `Email, to the mailbox connected for ${nameOf(d.receptionist)}`
      : `${knownChannel(d.connection) ?? 'A message'}, on the channel only you read at ${nameOf(d.receptionist)}`;

  const change = async (to: NotesToDestination | null) => {
    setBusy(true);
    setSaid(null);
    try {
      const result = await client.call(
        'meetings.notes_to.set',
        to === null ? { to: 'off' } : { to: to.kind, receptionist: to.receptionist, connection: to.connection },
      );
      if (result.kind === 'pending_approval') setWaiting(result.approval.id);
      else {
        setSaid({ tone: 'ok', text: to === null ? 'Off. You still get a notice with a link.' : 'Saved.' });
        await reload();
      }
    } catch (error) {
      setSaid({ tone: 'bad', text: error instanceof OperationError ? error.message : 'That did not work. Try again.' });
    } finally {
      setBusy(false);
    }
  };

  if (failed) return <StatusLine tone="bad">Could not read where your meeting notes go.</StatusLine>;
  if (state === null) return null;
  const others = state.choices.filter((c) => state.destination === null || keyOf(c) !== keyOf(state.destination));
  const pick = others.find((c) => keyOf(c) === chosen) ?? others[0];
  return (
    <section className="card settings-group" aria-label="Where your meeting notes go" data-card="notes-to">
      <h2>Where your meeting notes go</h2>
      <p className="small muted">
        After every meeting, of every receptionist: the summary, what was decided, and who does what by when. Only to
        you, never to the guests.
      </p>
      <p data-value>{state.destination === null ? 'Only a notice with a link.' : inWords(state.destination)}</p>
      {state.not_sent > 0 ? (
        <StatusLine tone="warn">
          {state.not_sent === 1
            ? 'The notes of one meeting could not be sent. They are on its page.'
            : `The notes of ${state.not_sent} meetings could not be sent. They are on their pages.`}
        </StatusLine>
      ) : null}
      {said ? <StatusLine tone={said.tone}>{said.text}</StatusLine> : null}
      {waiting ? (
        <ApproveHere
          key={waiting}
          id={waiting}
          label="send the notes there"
          onApproved={() => {
            setWaiting(null);
            setChosen('');
            setSaid({ tone: 'ok', text: 'Saved. The notes of the next meeting go there.' });
            void reload();
          }}
          onRefused={() => setWaiting(null)}
        />
      ) : pick ? (
        <div className="setting-edit">
          <label className="lbl">
            Send the full notes to
            <select className="field" value={keyOf(pick)} onChange={(event) => setChosen(event.target.value)}>
              {others.map((c) => (
                <option key={keyOf(c)} value={keyOf(c)}>
                  {inWords(c)}
                </option>
              ))}
            </select>
          </label>
          <Button disabled={busy} onClick={() => void change(pick)}>
            Send them there
          </Button>
        </div>
      ) : state.destination === null ? (
        <p className="small muted">
          Connect Gmail, or a channel only you read, on a receptionist's Conversations page first.
        </p>
      ) : null}
      {state.destination !== null && waiting === null ? (
        <Button variant="secondary" disabled={busy} onClick={() => void change(null)}>
          Stop sending them
        </Button>
      ) : null}
    </section>
  );
}
