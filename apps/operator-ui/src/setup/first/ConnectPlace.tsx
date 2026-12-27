// "Connect" (PANT-3527): after the first talk, what comes next, one thing at a time: a phone number, a calendar,
// another role copied from this one, and more knowledge. "Not now" shows the next one; nothing is pushed. After the
// last one setup is over: it says so, and offers the one thing left, switching answering on.
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { OperationError } from '../../api/client';
import type { SetupRoleKind } from '../../api/operations';
import { useServices } from '../../app/services';
import { Button } from '../../components/Button';
import { Mark } from '../../components/Mark';
import { StatusLine } from '../../components/StatusLine';
import { CustomizeParts } from '../../customize/CustomizeIt';
import { AnsweringHere } from '../../screens/Answering';
import { CALENDAR_PATH } from '../../screens/Calendar';
import { PHONE_PATH } from '../../screens/Settings';
import { viewOf } from '../view';
import { copyOf, ROLE_WORDS } from './draft';
import { NEXT_ONE, RECEPTIONIST_PATH, TALK_PATH, useFirst } from './state';

export const OFFERS = ['A phone number', 'A calendar', 'Another role', 'More knowledge'] as const;
const OTHER_KINDS: SetupRoleKind[] = ['sales', 'general-screener', 'internal-assistant'];

export function ConnectPlace() {
  const { client } = useServices();
  const { state, change } = useFirst();
  const [, go] = useLocation();
  const [kind, setKind] = useState<SetupRoleKind>('sales');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const at = state.next;
  const done = at >= OFFERS.length;

  const copy = async () => {
    setBusy(true);
    try {
      const shown = await client.call('setup.chat.show', state.chat ? { chat_id: state.chat } : {});
      if (shown.kind !== 'done') return;
      const next = await copyOf(client, viewOf(shown.data, shown.untrusted), { kind });
      if (!next) return;
      change({ ...NEXT_ONE, chat: next.id });
      go(RECEPTIONIST_PATH);
    } catch (caught) {
      setError(caught instanceof OperationError ? caught.message : 'Cardea could not be reached. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="connect-title" className="first-place">
      <h2 id="connect-title">Connect</h2>
      {state.talked ? null : (
        <p className="small muted">
          Best after a first talk: <Link href={TALK_PATH}>talk to your receptionist</Link>.
        </p>
      )}
      {error ? <StatusLine tone="bad">{error}</StatusLine> : null}
      {state.slug ? (
        <details className="card first-customize">
          <summary>
            <strong>Customize it</strong> <span className="small muted">Optional: its voice, persona and face</span>
          </summary>
          <CustomizeParts slug={state.slug} />
        </details>
      ) : null}
      {done ? (
        <>
          <p className="setup-done first-ready" role="status">
            <span aria-hidden="true">
              <Mark />
            </span>
            <strong>{state.slug ? 'Your receptionist is ready.' : 'That is everything.'}</strong>
          </p>
          {state.slug ? <AnsweringHere slug={state.slug} /> : null}
          <div className="first-actions">
            <Link href="/home" className="btn btn-primary">
              Go to Home
            </Link>
            <Button variant="quiet" onClick={() => change({ next: 0 })}>
              Look at the four offers again
            </Button>
          </div>
        </>
      ) : (
        <div className="card first-offer" aria-live="polite">
          <p className="small muted">
            {at + 1} of {OFFERS.length}
          </p>
          <h3>{OFFERS[at]}</h3>
          {at === 0 ? (
            <>
              <p>Give it a number of its own, so people can call it. The price is shown before anything is bought.</p>
              <Link href={PHONE_PATH} className="btn btn-primary">
                Get a phone number
              </Link>
            </>
          ) : at === 1 ? (
            <>
              <p>
                Cal.com, Calendly or Google Calendar: it sees when you are free, offers those times and books the call.
              </p>
              <Link href={CALENDAR_PATH} className="btn btn-primary">
                Connect a calendar
              </Link>
            </>
          ) : at === 2 ? (
            <>
              <p>Another job, copied from this one: the same company and the same assistant, ready to change.</p>
              <label>
                Which job
                <select
                  className="field"
                  value={kind}
                  onChange={(event) => setKind(event.target.value as SetupRoleKind)}
                >
                  {OTHER_KINDS.map((one) => (
                    <option key={one} value={one}>
                      {ROLE_WORDS[one]}
                    </option>
                  ))}
                </select>
              </label>
              <Button disabled={busy} onClick={() => void copy()}>
                Copy it for {ROLE_WORDS[kind].toLowerCase()}
              </Button>
            </>
          ) : (
            <>
              <p>Add pages, files or answers it does not have yet, and see what it already knows.</p>
              <Link href="/knowledge" className="btn btn-primary">
                Add knowledge
              </Link>
            </>
          )}
          <Button variant="quiet" onClick={() => change({ next: state.next + 1 })}>
            {at === OFFERS.length - 1 ? 'Finish' : 'Not now'}
          </Button>
        </div>
      )}
    </section>
  );
}
