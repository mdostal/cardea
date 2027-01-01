// Decides one waiting change where the person meets it (D110): what will change, then Approve or Turn it down. Each
// change takes its own click. One that can no longer succeed says so and can only be removed (PANT-3520). What is decided at a terminal only shows the command instead, and so does a change
// this page cannot read. A change that takes a key (a new carrier, calendar or channel, PANT-3412) asks for it here,
// in boxes the page never reads into its state; a wrong one is refused in plain words and typed again in place.
// Connecting Gmail (PANT-3413), or choosing Google as the read or booking calendar (PANT-3414), takes the client
// secret here, then sends the person to Google's consent page in this browser; Cardea applies the change when Google
// sends them back. Away from http://127.0.0.1 the page says what
// to register with Google first, and offers the terminal command as the other way.
// A change whose target was changed since it was asked (PANT-3542) shows both values; Approve then says they were seen.
import { type FormEvent, useContext, useEffect, useState } from 'react';
import { OperationError } from '../api/client';
import type { WaitingChange } from '../api/person';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { KEY_KEPT, KeyBoxes, takeKeys } from '../setup/AdapterKeyForm';
import { ApprovalsContext } from './approvals';
import { ROW_KEYS } from './rows';
import { useServices } from './services';

export interface ApproveHereProps {
  id: string;
  /** What is changed, for the name of the buttons when several wait on one page. */
  label?: string;
  /** Leave the description out where the page already shows it. */
  brief?: boolean;
  /** Runs once it was applied, with what the operation answered. */
  onApproved?(data: unknown): void;
  onRefused?(): void;
  /** Words over the key boxes in place of the ones about a stored key, for a one-time code (PANT-3505). */
  keyNote?: string;
  /** Goes to Google's consent page (Gmail or Google Calendar); the whole page leaves Cardea, so it is replaceable only in tests. */
  goTo?(url: string): void;
}

type State = 'open' | 'busy' | 'approved' | 'refused';

/** More lines than this scroll in a box of their own, so the buttons and the page below stay in reach. */
const LONG_LIST = 8;

const leaveForGoogle = (url: string) => window.location.assign(url);

export function ApproveHere({
  id,
  label,
  brief = false,
  onApproved,
  onRefused,
  keyNote,
  goTo = leaveForGoogle,
}: ApproveHereProps) {
  const { person } = useServices();
  const approvals = useContext(ApprovalsContext);
  const [change, setChange] = useState<WaitingChange | null>(null);
  const [state, setState] = useState<State>('open');
  const [problem, setProblem] = useState<string | null>(null);
  const [registered, setRegistered] = useState(false);

  useEffect(() => {
    let live = true;
    person.look(id).then(
      (found) => live && setChange(found),
      (error: unknown) => live && setProblem(error instanceof OperationError ? error.message : 'Not readable here.'),
    );
    return () => {
      live = false;
    };
  }, [person, id]);

  // The change is decided here, so the notice above the page that points to the approvals would only say it twice.
  const dismiss = approvals?.dismiss;
  const noticed = approvals?.notices.some((one) => one.id === id) ?? false;
  useEffect(() => {
    if (noticed) dismiss?.(id);
  }, [noticed, dismiss, id]);

  const keys = change?.keys ?? [];
  const google = change?.google_consent;
  const long = (change?.details.length ?? 0) > LONG_LIST;
  const decide = async (yes: boolean, typed?: Record<string, string>) => {
    setState('busy');
    setProblem(null);
    try {
      let data: unknown;
      if (yes) {
        const options = {
          ...(registered ? { registered: true } : {}),
          ...(change?.changed === undefined ? {} : { changedSeen: true }),
        };
        const approved = await person.approve(id, typed, Object.keys(options).length > 0 ? options : undefined);
        if (approved.consent_url !== undefined) {
          // Nothing is applied yet: Google asks the person, then sends them back to Cardea, which applies it.
          goTo(approved.consent_url);
          return;
        }
        data = approved.data;
      } else {
        await person.refuse(id);
      }
      setState(yes ? 'approved' : 'refused');
      // The row stays for a moment, so the answer can be read before the list closes up.
      approvals?.decided(id);
      approvals?.dismiss(id);
      approvals?.refresh();
      if (yes) onApproved?.(data);
      else onRefused?.();
    } catch (error) {
      setState('open');
      setProblem(error instanceof OperationError ? error.message : 'That did not work. Try again.');
      // It may have changed meanwhile: read it again, so both values show before the next Approve.
      if (yes) person.look(id).then(setChange, () => {});
    }
  };

  const approveWithKeys = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (state === 'busy') return;
    void decide(true, takeKeys(event.currentTarget, keys));
  };

  if (state === 'approved') {
    return (
      <div className="just-approved">
        <StatusLine tone="ok">Approved. It is in place now.</StatusLine>
      </div>
    );
  }
  if (state === 'refused') return <StatusLine tone="info">Turned down. Nothing changed.</StatusLine>;
  const named = label === undefined ? {} : { yes: `Approve: ${label}`, no: `Turn it down: ${label}` };
  return (
    <div className="approve-here" data-approval={id}>
      {change && !brief ? <p>{change.summary}</p> : null}
      {change && change.details.length > 0 ? (
        <>
          {long ? (
            <p className="small muted">All {change.details.length} lines are in this box. Scroll to read them.</p>
          ) : null}
          <ul
            className={long ? 'small long-changes' : 'small'}
            aria-label="What changes"
            {...(long ? { tabIndex: 0 } : {})}
          >
            {change.details.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      ) : null}
      {change?.changed ? (
        <div className="approval-changed" data-testid="approval-changed">
          <StatusLine tone="warn">Changed since this was asked. Look at both values before you approve.</StatusLine>
          <dl className="small">
            <dt>{change.changed.name} when asked</dt>
            <dd>
              <code>{change.changed.before ?? 'not set'}</code>
            </dd>
            <dt>{change.changed.name} now</dt>
            <dd>
              <code>{change.changed.now ?? 'not set'}</code>
            </dd>
          </dl>
        </div>
      ) : null}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {change?.outdated !== undefined ? (
        <>
          <StatusLine tone="warn">{change.outdated}</StatusLine>
          <Button
            variant="secondary"
            disabled={state === 'busy'}
            rowKey={ROW_KEYS.turnDown}
            aria-label={label === undefined ? undefined : `Remove: ${label}`}
            onClick={() => void decide(false)}
          >
            Remove it
          </Button>
        </>
      ) : change && !change.terminal_only ? (
        <form className="approve-buttons" onSubmit={approveWithKeys} autoComplete="off">
          {keys.length > 0 ? (
            <div className="model-key">
              <p className="small">
                {keyNote ?? 'Type the key with your approval. It is stored only once you approve.'}
              </p>
              <KeyBoxes title="" keys={keys} disabled={state === 'busy'} />
              {keyNote === undefined ? <p className="small muted">{KEY_KEPT}</p> : null}
            </div>
          ) : null}
          {change.not_here ? (
            <StatusLine tone="info">{change.not_here}</StatusLine>
          ) : google?.not_here ? (
            <StatusLine tone="info">{google.register}</StatusLine>
          ) : google ? (
            <div className="google-consent">
              <p className="small">{google.purpose} Google then sends you back to Cardea, which applies the change.</p>
              {google.ready ? null : (
                <>
                  <p className="small">{google.register}</p>
                  <label className="small">
                    <input
                      type="checkbox"
                      checked={registered}
                      disabled={state === 'busy'}
                      onChange={(event) => setRegistered(event.currentTarget.checked)}
                    />{' '}
                    I added {google.redirect_uri ?? 'this address'} to my Google client
                  </label>
                  <AtATerminal command={google.terminal}>
                    <p className="small muted">On the computer that runs Cardea, instead of registering the address.</p>
                  </AtATerminal>
                </>
              )}
            </div>
          ) : null}
          {change.not_here || google?.not_here ? null : (
            <Button type="submit" disabled={state === 'busy'} aria-label={named.yes} rowKey={ROW_KEYS.approve}>
              {state === 'busy' ? 'Working...' : google ? 'Approve and go to Google' : 'Approve'}
            </Button>
          )}
          <Button
            variant="secondary"
            disabled={state === 'busy'}
            rowKey={ROW_KEYS.turnDown}
            aria-label={named.no}
            onClick={() => void decide(false)}
          >
            Turn it down
          </Button>
        </form>
      ) : change || problem ? (
        <>
          <p className="small">
            {change
              ? 'This change is decided at a terminal on purpose, so no page approves it.'
              : 'This page cannot show this change, so it cannot approve it here.'}
          </p>
          <AtATerminal command={`cardea approve ${id}`} />
        </>
      ) : (
        <p className="small muted">Looking what changes...</p>
      )}
    </div>
  );
}
