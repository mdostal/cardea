// Whether the receptionist answers people outside (PANT-3424), first on Settings, in plain words. Switching it on
// or off is an approval-required change (D41): it is asked for here and approved here by the signed-in person (D110).
import { useState } from 'react';
import { type CallResult, type Confirm, OperationError, type PendingApproval } from '../api/client';
import { ApproveHere } from '../app/ApproveHere';
import { ANSWERING } from '../app/connections';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';

type Saved = { kind: 'idle' } | { kind: 'pending'; approval: PendingApproval } | { kind: 'failed'; message: string };

export function Answering({
  settings,
  set,
  share,
  changed,
}: {
  settings: readonly { setting: string; value: unknown }[];
  set(key: string, value: string, confirm: Confirm): Promise<CallResult<unknown>>;
  /** Given when it has facts to answer from: one approval then turns on whatever answering needs (PANT-3553). */
  share?: ((confirm: Confirm) => Promise<CallResult<unknown>>) | undefined;
  changed(): void;
}) {
  const [saved, setSaved] = useState<Saved>({ kind: 'idle' });
  const row = settings.find(({ setting }) => setting === ANSWERING);
  if (row === undefined) return null;
  const on = String(row.value) === 'true';
  const run = async (confirm: Confirm) => {
    try {
      const result = await (!on && share ? share(confirm) : set(ANSWERING, on ? 'false' : 'true', confirm));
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
