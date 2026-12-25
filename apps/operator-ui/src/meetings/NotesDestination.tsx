// "Where your private notes go" on the Settings screen (PANT-3505, s18-private-notes, D110): the live view always,
// and one Slack direct message once it is verified. A signed-in person names the Slack user or DM; that only asks
// (`meetings.companion.slack.set`), and they approve it here, which sends the code to the DM. Then they ask to
// verify and type the code with Approve: it goes out in that one request and the page keeps none of it. A wrong code
// changes nothing and says so. A channel or a group is refused here before anything is asked, and again by the
// server. Clearing only narrows where notes go, after its confirmation.
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { OperationError } from '../api/client';
import type { NoteDestination } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';

type Waiting = { step: 'set' | 'verify'; id: string };

/** Why a destination can never take notes, told from the id alone; the server says the same. */
export function refusedHere(destination: string): string | undefined {
  const id = destination.trim().toUpperCase();
  if (id.startsWith('C')) return 'Notes go to a direct message with one person, never to a channel.';
  if (id.startsWith('G')) return 'Notes go to a direct message with one person, never to a group.';
  if (!/^[UWD][A-Z0-9]{6,}$/.test(id)) {
    return 'That is not a Slack user or direct message id. It starts with U, W or D.';
  }
  return undefined;
}

const until = (at: string | undefined) =>
  at === undefined ? '' : ` until ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;

export function NotesDestination({ slug }: { slug: string }) {
  const { client } = useServices();
  const [state, setState] = useState<NoteDestination | null>(null);
  const [failed, setFailed] = useState(false);
  const [destination, setDestination] = useState('');
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      const result = await client.call('meetings.companion.slack.status', { slug });
      if (result.kind === 'done') setState(result.data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [client, slug]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Asks to verify: the code is typed with Approve, below. */
  const askToVerify = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await client.call('meetings.companion.slack.verify', { slug });
      if (result.kind === 'pending_approval') setWaiting({ step: 'verify', id: result.approval.id });
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const name = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setNotice(null);
    const refused = refusedHere(destination);
    if (refused !== undefined) {
      setProblem(`${refused} Nothing changed.`);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const result = await client.call('meetings.companion.slack.set', { slug, destination: destination.trim() });
      if (result.kind === 'pending_approval') setWaiting({ step: 'set', id: result.approval.id });
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const decided = async (step: Waiting['step'], approved: boolean) => {
    setWaiting(null);
    await reload();
    if (!approved) return;
    if (step === 'set') {
      setDestination('');
      setNotice('Cardea sent a code to that Slack direct message. Type it below.');
      await askToVerify();
    } else {
      setNotice('Verified. Private notes go to that Slack direct message too.');
    }
  };

  const clear = async (confirm: (text: string) => Promise<boolean>) => {
    setProblem(null);
    try {
      await client.call('meetings.companion.slack.clear', { slug }, { confirm });
      setWaiting(null);
      setNotice('Cleared. Private notes wait in the live view only.');
      await reload();
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Not cleared; try again.');
    }
  };

  const slack =
    state === null
      ? '...'
      : state.state === 'verified'
        ? `verified: ${state.user ?? ''}`
        : state.state === 'pending'
          ? `a code is waiting for ${state.user ?? ''}${until(state.expires_at)}`
          : 'none';

  return (
    <section className="card settings-group" aria-label="Where your private notes go" data-group="private-notes">
      <h2>Where your private notes go</h2>
      <p className="small muted">
        The notes the internal assistant writes for you during a meeting. They go nowhere else.
      </p>
      {failed ? <StatusLine tone="bad">Could not read where private notes go.</StatusLine> : null}
      <ul className="settings">
        <li className="setting" data-destination="live">
          <div className="setting-h">
            <span className="setting-name">The live view</span>
            <span className="setting-value">always</span>
          </div>
        </li>
        <li className="setting" data-destination="slack" data-state={state?.state ?? 'loading'}>
          <div className="setting-h">
            <span className="setting-name">Slack direct message</span>
            <span className="setting-value" data-value>
              {slack}
            </span>
          </div>
        </li>
      </ul>
      {notice ? <StatusLine tone="ok">{notice}</StatusLine> : null}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {waiting ? (
        <ApproveHere
          key={waiting.id}
          id={waiting.id}
          label={waiting.step === 'set' ? 'send the code' : 'verify the code'}
          keyNote="Type the code from the Slack direct message with your approval. It is checked once and kept nowhere."
          onApproved={() => void decided(waiting.step, true)}
          onRefused={() => void decided(waiting.step, false)}
        />
      ) : null}
      {state !== null && state.state !== 'verified' && waiting === null ? (
        <form className="setting-edit" onSubmit={name} autoComplete="off">
          <label className="lbl">
            Your Slack user id or the id of your direct message with Cardea
            <input
              className="field"
              autoComplete="off"
              placeholder="U0123ABCD"
              value={destination}
              onChange={(event) => setDestination(event.target.value)}
            />
          </label>
          <p className="small muted">One person only: a channel or a group is refused.</p>
          <Button type="submit" disabled={busy || destination.trim() === ''}>
            Send me a code
          </Button>
        </form>
      ) : null}
      {state?.state === 'pending' && waiting === null ? (
        <Button variant="secondary" disabled={busy} onClick={() => void askToVerify()}>
          Type the code
        </Button>
      ) : null}
      {state !== null && state.state !== 'none' ? (
        <ConfirmButton label="Clear the Slack direct message" variant="secondary" run={clear} />
      ) : null}
    </section>
  );
}
