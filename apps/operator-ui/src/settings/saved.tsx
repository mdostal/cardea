// What came of a protected change from the browser: it waits for a yes right here (D110), it was refused, or it is
// saved. Shared by the settings pages whose changes a signed-in person approves in place.
import { useState } from 'react';
import { type CallResult, OperationError, type PendingApproval } from '../api/client';
import { ApproveHere } from '../app/ApproveHere';
import { StatusLine } from '../components/StatusLine';
import { WAITING } from '../wizard/Review';

export type Saved =
  | { kind: 'idle' }
  | { kind: 'saved' }
  | { kind: 'pending'; approval: PendingApproval }
  | { kind: 'failed'; message: string };

const words = (error: unknown) => (error instanceof OperationError ? error.message : 'Not saved; try again.');

/** What came of a change: it waits for a yes here, it was refused, or it is saved. */
export function Result({ saved, changed }: { saved: Saved; changed(): void }) {
  if (saved.kind === 'failed') return <StatusLine tone="bad">{saved.message}</StatusLine>;
  if (saved.kind === 'saved') return <StatusLine tone="ok">Saved</StatusLine>;
  if (saved.kind === 'idle') return null;
  return (
    <div className="pending-approval" data-approval={saved.approval.id}>
      <StatusLine tone="warn">{WAITING}. Nothing changed yet.</StatusLine>
      <ApproveHere id={saved.approval.id} onApproved={changed} />
    </div>
  );
}

export function useSaved() {
  const [saved, setSaved] = useState<Saved>({ kind: 'idle' });
  const run = async (send: () => Promise<CallResult<unknown>>): Promise<boolean> => {
    try {
      const result = await send();
      setSaved(result.kind === 'pending_approval' ? { kind: 'pending', approval: result.approval } : { kind: 'saved' });
      return true;
    } catch (error) {
      setSaved({ kind: 'failed', message: words(error) });
      return false;
    }
  };
  return { saved, run, clear: () => setSaved({ kind: 'idle' }) };
}
