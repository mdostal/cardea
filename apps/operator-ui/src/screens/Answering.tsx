// Whether the receptionist answers people outside (PANT-3424), first on Settings, in plain words. Switching it on
// or off is an approval-required change (D41): it is asked for here and approved here by the signed-in person (D110).
// Switching on is `settings.answering` (PANT-3553): one approval turns on every switch answering still needs, which
// it names, so a receptionist made by an older version, with no answer rules and a basic level, answers too.
import { useState } from 'react';
import { type CallResult, type Confirm, OperationError, type PendingApproval } from '../api/client';
import { ApproveHere } from '../app/ApproveHere';
import { ANSWERING, answersPeople } from '../app/connections';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';

type Saved = { kind: 'idle' } | { kind: 'pending'; approval: PendingApproval } | { kind: 'failed'; message: string };

export function Answering({
  view,
  switchTo,
  changed,
}: {
  view: { answering?: boolean; settings: readonly { setting: string; value: unknown }[] };
  switchTo(state: 'on' | 'off', confirm: Confirm): Promise<CallResult<unknown>>;
  changed(): void;
}) {
  const [saved, setSaved] = useState<Saved>({ kind: 'idle' });
  if (view.answering === undefined && !view.settings.some(({ setting }) => setting === ANSWERING)) return null;
  const on = answersPeople(view);
  const run = async (confirm: Confirm) => {
    try {
      const result = await switchTo(on ? 'off' : 'on', confirm);
      setSaved(result.kind === 'pending_approval' ? { kind: 'pending', approval: result.approval } : { kind: 'idle' });
    } catch (error) {
      setSaved({ kind: 'failed', message: error instanceof OperationError ? error.message : 'Not saved; try again.' });
    }
  };
  return (
    <section className="card settings-group" aria-label="Answering" data-answering={on ? 'on' : 'off'}>
      <h2>Answering</h2>
      <StatusLine still tone={on ? 'ok' : 'warn'}>
        {on ? 'On. It answers people who call or write.' : 'Off. It answers nobody but you, on the Talk page.'}
      </StatusLine>
      {saved.kind === 'pending' ? (
        <div className="pending-approval" data-approval={saved.approval.id}>
          <ApproveHere
            id={saved.approval.id}
            onApproved={() => {
              setSaved({ kind: 'idle' });
              changed();
            }}
          />
        </div>
      ) : (
        <ConfirmButton
          variant={on ? 'secondary' : 'primary'}
          label={on ? 'Switch answering off' : 'Switch answering on'}
          run={run}
        />
      )}
      {saved.kind === 'failed' ? <StatusLine tone="bad">{saved.message}</StatusLine> : null}
    </section>
  );
}
