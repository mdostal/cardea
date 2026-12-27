// Whether the receptionist answers people outside (PANT-3424), first on Settings, in plain words. Switching it on
// or off is an approval-required change (D41): it is asked for here and approved here by the signed-in person (D110).
import { useCallback, useEffect, useState } from 'react';
import { type CallResult, type Confirm, OperationError, type PendingApproval } from '../api/client';
import { ApproveHere } from '../app/ApproveHere';
import { ANSWERING } from '../app/connections';
import { useServices } from '../app/services';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';
import { SHARED_BEFORE } from './Knowledge';

type Saved = { kind: 'idle' } | { kind: 'pending'; approval: PendingApproval } | { kind: 'failed'; message: string };

export function Answering({
  settings,
  set,
  share,
  changed,
  named,
  second = false,
}: {
  settings: readonly { setting: string; value: unknown }[];
  set(key: string, value: string, confirm: Confirm): Promise<CallResult<unknown>>;
  /** Given when it has facts to answer from: one approval then turns on whatever answering needs (PANT-3553). */
  share?: ((confirm: Confirm) => Promise<CallResult<unknown>>) | undefined;
  changed(): void;
  /** Whose answering it is, where a page shows more than one. */
  named?: string | undefined;
  /** True where another button on the page comes first. */
  second?: boolean;
}) {
  const [saved, setSaved] = useState<Saved>({ kind: 'idle' });
  const [switched, setSwitched] = useState(false);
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
      <h2>{named ? `Answering: ${named}` : 'Answering'}</h2>
      {/* A new line when it changes, so the check plays and the words are read out. */}
      <StatusLine key={String(on)} tone={on ? 'ok' : 'warn'} still={!switched}>
        {on ? 'On. It answers people who call or write.' : 'Off. It answers nobody but you, on the Talk page.'}
      </StatusLine>
      {saved.kind === 'pending' ? (
        <div className="pending-approval" data-approval={saved.approval.id}>
          <ApproveHere
            id={saved.approval.id}
            onApproved={() => {
              setSaved({ kind: 'idle' });
              setSwitched(true);
              changed();
            }}
          />
        </div>
      ) : (
        <ConfirmButton
          variant={on || second ? 'secondary' : 'primary'}
          label={on ? 'Switch answering off' : 'Switch answering on'}
          run={run}
        />
      )}
      {saved.kind === 'failed' ? <StatusLine tone="bad">{saved.message}</StatusLine> : null}
    </section>
  );
}

/** Answering for one receptionist on a page that holds no settings of its own, such as the end of the setup. */
export function AnsweringHere({ slug, named }: { slug: string; named?: string | undefined }) {
  const { client } = useServices();
  const [settings, setSettings] = useState<readonly { setting: string; value: unknown }[]>([]);
  const [knows, setKnows] = useState(false);
  const read = useCallback(() => {
    client.call('settings.show', { slug }).then(
      (result) => {
        if (result.kind !== 'done') return;
        setSettings(result.data.settings);
        setKnows(result.data.knowledge_entries?.some(({ level }) => level === 'public') ?? false);
      },
      () => undefined,
    );
  }, [client, slug]);
  useEffect(read, [read]);
  return (
    <Answering
      settings={settings}
      named={named}
      second
      set={(key, value, confirm) => client.call('settings.set', { slug, key, value }, { confirm })}
      share={
        knows
          ? (confirm) =>
              client.call(
                'knowledge.facts.share',
                { slug, list: SHARED_BEFORE, others: [], answering: true },
                { confirm },
              )
          : undefined
      }
      changed={read}
    />
  );
}
