// Decides one waiting change where the person meets it (D110): what will change, then Approve or Turn it down. Each
// change takes its own click. What is decided at a terminal only shows the command instead, and so does a change
// this page cannot read. A change that takes a key (a new carrier, calendar or channel, PANT-3412) asks for it here,
// in boxes the page never reads into its state; a wrong one is refused in plain words and typed again in place.
import { type FormEvent, useContext, useEffect, useState } from 'react';
import { OperationError } from '../api/client';
import type { WaitingChange } from '../api/person';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { KEY_KEPT, KeyBoxes, takeKeys } from '../setup/AdapterKeyForm';
import { ApprovalsContext } from './approvals';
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
}

type State = 'open' | 'busy' | 'approved' | 'refused';

export function ApproveHere({ id, label, brief = false, onApproved, onRefused }: ApproveHereProps) {
  const { person } = useServices();
  const approvals = useContext(ApprovalsContext);
  const [change, setChange] = useState<WaitingChange | null>(null);
  const [state, setState] = useState<State>('open');
  const [problem, setProblem] = useState<string | null>(null);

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

  const keys = change?.keys ?? [];
  const decide = async (yes: boolean, typed?: Record<string, string>) => {
    setState('busy');
    setProblem(null);
    try {
      const data = yes ? (await person.approve(id, typed)).data : await person.refuse(id);
      setState(yes ? 'approved' : 'refused');
      approvals?.dismiss(id);
      approvals?.refresh();
      if (yes) onApproved?.(data);
      else onRefused?.();
    } catch (error) {
      setState('open');
      setProblem(error instanceof OperationError ? error.message : 'That did not work. Try again.');
    }
  };

  const approveWithKeys = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (state === 'busy') return;
    void decide(true, takeKeys(event.currentTarget, keys));
  };

  if (state === 'approved') return <StatusLine tone="ok">Approved. It is in place now.</StatusLine>;
  if (state === 'refused') return <StatusLine tone="info">Turned down. Nothing changed.</StatusLine>;
  const named = label === undefined ? {} : { yes: `Approve: ${label}`, no: `Turn it down: ${label}` };
  return (
    <div className="approve-here" data-approval={id}>
      {change && !brief ? <p>{change.summary}</p> : null}
      {change && change.details.length > 0 ? (
        <ul className="small" aria-label="What changes">
          {change.details.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {change && !change.terminal_only ? (
        <form className="approve-buttons" onSubmit={approveWithKeys} autoComplete="off">
          {keys.length > 0 ? (
            <div className="model-key">
              <p className="small">Type the key with your approval. It is stored only once you approve.</p>
              <KeyBoxes title="" keys={keys} disabled={state === 'busy'} />
              <p className="small muted">{KEY_KEPT}</p>
            </div>
          ) : null}
          <Button type="submit" disabled={state === 'busy'} aria-label={named.yes}>
            {state === 'busy' ? 'Working...' : 'Approve'}
          </Button>
          <Button
            variant="secondary"
            disabled={state === 'busy'}
            aria-label={named.no}
            onClick={() => void decide(false)}
          >
            Turn it down
          </Button>
        </form>
      ) : change || problem ? (
        <p className="small">
          At a terminal on the machine that runs Cardea: <code>cardea approve {id}</code>
        </p>
      ) : (
        <p className="small muted">Looking what changes...</p>
      )}
    </div>
  );
}
