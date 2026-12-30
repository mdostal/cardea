// Whether the sound of meetings is kept (PANT-4250): asked on the Meetings page until somebody answers, and one line
// with a way to change it afterwards. `meetings.record_audio` is protected (D41): from the browser it answers with a
// pending approval that a signed-in person decides right here (D110). Until then nothing but words is kept.
import { useCallback, useEffect, useId, useState } from 'react';
import { type Confirm, OperationError, type PendingApproval } from '../api/client';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';
import { WAITING } from '../wizard/Review';

const SETTING = 'meetings.record_audio';

/** `null`: not read yet, or not readable. */
export type SoundKept = boolean | 'not_asked' | null;

export function useSoundKept(slug: string): { kept: SoundKept; read(): Promise<void> } {
  const { client } = useServices();
  const [kept, setKept] = useState<SoundKept>(null);
  const read = useCallback(async () => {
    try {
      const result = await client.call('settings.show', { slug });
      if (result.kind !== 'done') return;
      const row = result.data.settings.find(({ setting }) => setting === SETTING);
      if (row !== undefined) setKept(row.value === true || row.value === false ? row.value : 'not_asked');
    } catch {
      // Not readable by this sign-in: the page says nothing about it, and a start says the fuller line.
    }
  }, [client, slug]);
  useEffect(() => {
    void read();
  }, [read]);
  return { kept, read };
}

type Saved = { kind: 'idle' } | { kind: 'pending'; approval: PendingApproval } | { kind: 'failed'; message: string };

function Choice({ slug, now, changed }: { slug: string; now: boolean | null; changed(): Promise<void> }) {
  const { client } = useServices();
  const [choice, setChoice] = useState<boolean | null>(now);
  const [saved, setSaved] = useState<Saved>({ kind: 'idle' });
  const name = useId();
  const choose = (next: boolean) => {
    setChoice(next);
    setSaved({ kind: 'idle' });
  };
  const send = async (confirm: Confirm) => {
    try {
      const result = await client.call('settings.set', { slug, key: SETTING, value: String(choice) }, { confirm });
      if (result.kind === 'pending_approval') setSaved({ kind: 'pending', approval: result.approval });
      else await changed();
    } catch (error) {
      setSaved({ kind: 'failed', message: error instanceof OperationError ? error.message : 'Not saved; try again.' });
    }
  };
  return (
    <>
      <fieldset className="choices">
        <legend className="visually-hidden">Keep the sound of meetings</legend>
        <label className="choice">
          <input type="radio" name={name} checked={choice === true} onChange={() => choose(true)} />
          <span>
            <strong>Keep the sound</strong>
            <span className="small muted">
              {' '}
              You can play any line of the transcript. It stays on the computer that runs Cardea, about 22 MB an hour.
              Everyone in the meeting is told at the start. If somebody says “stop recording”, it stops and the sound is
              deleted.
            </span>
          </span>
        </label>
        <label className="choice">
          <input type="radio" name={name} checked={choice === false} onChange={() => choose(false)} />
          <span>
            <strong>Only what was said, as text</strong>
            <span className="small muted"> The transcript and the notes.</span>
          </span>
        </label>
      </fieldset>
      <p className="small muted">Some places require everyone to agree first. Check the rules where you all are.</p>
      {choice === null || choice === now ? null : <ConfirmButton label="Ask for approval" run={send} />}
      {saved.kind === 'pending' ? (
        <div className="pending-approval" data-approval={saved.approval.id}>
          <StatusLine tone="warn">{WAITING}. Nothing changed yet.</StatusLine>
          <ApproveHere id={saved.approval.id} onApproved={() => void changed()} />
        </div>
      ) : null}
      {saved.kind === 'failed' ? <StatusLine tone="bad">{saved.message}</StatusLine> : null}
    </>
  );
}

export function MeetingSound({ slug, kept, changed }: { slug: string; kept: SoundKept; changed(): Promise<void> }) {
  if (kept === null) return null;
  if (kept === 'not_asked') {
    return (
      <section className="card" aria-label="Keep the sound of meetings">
        <h2>Keep the sound of meetings?</h2>
        <p className="muted">Until you choose, only the text is kept.</p>
        <Choice slug={slug} now={null} changed={changed} />
      </section>
    );
  }
  return (
    <details className="card meeting-sound">
      <summary>{kept ? 'The sound of meetings is kept' : 'The sound of meetings is not kept'}</summary>
      <Choice key={String(kept)} slug={slug} now={kept} changed={changed} />
    </details>
  );
}
