// Whether phone calls are recorded, in plain words (PANT-3736): what callers hear first, what it can cost, where the
// sound is kept and for how long. `recording.audio_default` is protected (D41): from the browser it answers with a
// pending approval that a signed-in person decides right here (D110). How long the sound is kept is an ordinary
// setting, and asks before anything would be deleted sooner.
import { useId, useState } from 'react';
import { type CallResult, type Confirm, OperationError, type PendingApproval } from '../api/client';
import type { SettingsView } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';
import { WAITING } from '../wizard/Review';
import { RecordingWords } from './RecordingWords';

const CANNOT: Readonly<Record<string, string>> = {
  not_this_company: 'Cardea cannot record with your phone company yet. Only the written transcript is kept.',
  not_this_way: 'The way your calls run now cannot be recorded. Only the written transcript is kept.',
};

const DAYS = ['7', '30', '90', '365', 'keep'] as const;
const daysWords = (value: string) => (value === 'keep' ? 'Until I delete it' : `${value} days`);

type Saved =
  | { kind: 'idle' }
  | { kind: 'saved' }
  | { kind: 'pending'; approval: PendingApproval }
  | { kind: 'failed'; key: string; message: string };

export function Recording({
  view,
  set,
  changed,
}: {
  view: SettingsView;
  set(key: string, value: string, confirm: Confirm): Promise<CallResult<unknown>>;
  changed(): void;
}) {
  const value = (name: string) => view.settings.find(({ setting }) => setting === name)?.value ?? null;
  const now = value('recording.audio_default') === null ? null : String(value('recording.audio_default')) === 'true';
  const kept = String(value('retention.recordings_days') ?? 'keep');
  const [records, setRecords] = useState<boolean | null>(now);
  const [days, setDays] = useState(kept);
  const [saved, setSaved] = useState<Saved>({ kind: 'idle' });
  const name = useId();

  const recording = view.call_recording;
  const cannot = CANNOT[recording?.possible ?? ''];

  const send = (key: string, next: string) => async (confirm: Confirm) => {
    try {
      const result = await set(key, next, confirm);
      setSaved(result.kind === 'pending_approval' ? { kind: 'pending', approval: result.approval } : { kind: 'saved' });
    } catch (error) {
      setSaved({
        kind: 'failed',
        key,
        message: error instanceof OperationError ? error.message : 'Not saved; try again.',
      });
    }
  };
  /** Said beside the button that was pressed. */
  const failed = (key: string) =>
    saved.kind === 'failed' && saved.key === key ? <StatusLine tone="bad">{saved.message}</StatusLine> : null;
  const choose = (next: boolean) => {
    setRecords(next);
    setSaved({ kind: 'idle' });
  };

  return (
    <>
      <section className="card settings-group" aria-label="Record phone calls" data-group="recording">
        <h2>Record phone calls</h2>
        <p className="small muted" data-recording={String(now)}>
          {now === null
            ? 'Not chosen yet, so no call is taken.'
            : now
              ? 'Now: calls are recorded.'
              : 'Now: not recorded.'}{' '}
          A change takes effect only after a signed-in person approves it.
        </p>
        {cannot ? <StatusLine tone="warn">{cannot}</StatusLine> : null}
        <fieldset className="choices">
          <legend className="visually-hidden">Record phone calls</legend>
          <label className="choice">
            <input type="radio" name={name} checked={records === false} onChange={() => choose(false)} />
            <span>
              <strong>Do not record</strong>
              <span className="small muted"> The written transcript is kept.</span>
            </span>
          </label>
          <label className="choice">
            <input type="radio" name={name} checked={records === true} onChange={() => choose(true)} />
            <span>
              <strong>Record</strong>
              <span className="small muted">
                {' '}
                You can play each call, with the caller and Cardea on separate sides.
              </span>
            </span>
          </label>
        </fieldset>
        <dl className="recording-facts">
          <dt>If they ask to stop</dt>
          <dd>
            Recording stops at once and does not start again on that call. It also stops when a call is put through.
          </dd>
          <dt>What it costs</dt>
          <dd>Your phone company may charge for recording a call and for keeping it. Look at its price list.</dd>
          {recording?.kept ? (
            <>
              <dt>Where it is</dt>
              <dd>
                {recording.kept === 'phone_company'
                  ? 'In your account at the phone company.'
                  : 'On the computer that runs Cardea. The copy at the phone company is deleted.'}
              </dd>
            </>
          ) : null}
        </dl>
        <p className="small muted">
          Callers are always told first. Some places also require them to agree. Check the rules where you and they are;
          following them is up to you.
        </p>
        {records === null || records === now ? null : (
          <ConfirmButton label="Ask for approval" run={send('recording.audio_default', String(records))} />
        )}
        {failed('recording.audio_default')}
        {saved.kind === 'pending' ? (
          <div className="pending-approval" data-approval={saved.approval.id}>
            <StatusLine tone="warn">{WAITING}. Nothing changed yet.</StatusLine>
            <ApproveHere id={saved.approval.id} onApproved={changed} />
          </div>
        ) : null}
      </section>
      <RecordingWords
        slug={view.receptionist}
        stored={String(value('recording.wording') ?? 'long')}
        set={set}
        changed={changed}
      />
      <section className="card settings-group" aria-label="How long recordings are kept" data-group="recordings-kept">
        <h2>How long recordings are kept</h2>
        <label className="lbl">
          Delete the sound of a call after
          <select
            className="field"
            value={days}
            onChange={(event) => {
              setDays(event.target.value);
              setSaved({ kind: 'idle' });
            }}
          >
            {[...new Set<string>([...DAYS, kept])].map((one) => (
              <option key={one} value={one}>
                {daysWords(one)}
              </option>
            ))}
          </select>
        </label>
        <p className="small muted">The written transcript is not deleted with it.</p>
        {days === kept ? null : <ConfirmButton label="Save" run={send('retention.recordings_days', days)} />}
        {saved.kind === 'saved' ? <StatusLine tone="ok">Saved</StatusLine> : null}
        {failed('retention.recordings_days')}
      </section>
    </>
  );
}
