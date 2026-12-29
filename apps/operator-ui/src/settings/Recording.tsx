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

/** Word for word what a caller hears; the service speaks it and cannot be told to leave it out. */
export const CALLERS_HEAR =
  'This call is being recorded. If you would rather it was not, say "stop recording" at any time.';

const RECORDS: Readonly<Record<string, string>> = {
  'channel.phone-twilio': 'Twilio',
  'channel.phone-plivo': 'Plivo',
};
/** The one way of running a call that hears a caller ask to stop. */
const HEARS_STOP = 'voice_runtime.carrier_speech';

const DAYS = ['7', '30', '90', '365', 'keep'] as const;
const daysWords = (value: string) => (value === 'keep' ? 'Until I delete it' : `${value} days`);

type Saved =
  | { kind: 'idle' }
  | { kind: 'saved' }
  | { kind: 'pending'; approval: PendingApproval }
  | { kind: 'failed'; message: string };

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
  const adapter = (name: string) => view.adapters.find(({ capability }) => capability === name)?.adapter ?? null;
  const now = value('recording.audio_default') === null ? null : String(value('recording.audio_default')) === 'true';
  const kept = String(value('retention.recordings_days') ?? 'keep');
  const [records, setRecords] = useState<boolean | null>(now);
  const [days, setDays] = useState(kept);
  const [saved, setSaved] = useState<Saved>({ kind: 'idle' });
  const name = useId();

  const channel = adapter('channel');
  const company = channel === null ? undefined : RECORDS[channel];
  const runtime = adapter('voice_runtime');
  const cannot =
    channel?.startsWith('channel.phone-') && company === undefined
      ? 'Cardea cannot record with your phone company yet. Only the written transcript is kept.'
      : company !== undefined && runtime !== null && runtime !== HEARS_STOP
        ? 'The way your calls run now cannot be recorded. Only the written transcript is kept.'
        : null;

  const send = (key: string, next: string) => async (confirm: Confirm) => {
    try {
      const result = await set(key, next, confirm);
      setSaved(result.kind === 'pending_approval' ? { kind: 'pending', approval: result.approval } : { kind: 'saved' });
    } catch (error) {
      setSaved({ kind: 'failed', message: error instanceof OperationError ? error.message : 'Not saved; try again.' });
    }
  };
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
          <dt>Callers hear this first, always</dt>
          <dd>“{CALLERS_HEAR}”</dd>
          <dt>If they ask to stop</dt>
          <dd>
            Recording stops at once and does not start again on that call. It also stops when a call is put through.
          </dd>
          <dt>What it costs</dt>
          <dd>Your phone company may charge for recording a call and for keeping it. Look at its price list.</dd>
          <dt>Where it is</dt>
          <dd>
            {channel === 'channel.phone-twilio'
              ? 'In your Twilio account.'
              : 'On the computer that runs Cardea. The copy at the phone company is deleted.'}
          </dd>
        </dl>
        <p className="small muted">
          Some places require callers to agree first. Check the rules where you and they are.
        </p>
        {records === null || records === now ? null : (
          <ConfirmButton label="Ask for approval" run={send('recording.audio_default', String(records))} />
        )}
        {saved.kind === 'pending' ? (
          <div className="pending-approval" data-approval={saved.approval.id}>
            <StatusLine tone="warn">{WAITING}. Nothing changed yet.</StatusLine>
            <ApproveHere id={saved.approval.id} onApproved={changed} />
          </div>
        ) : null}
      </section>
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
        {saved.kind === 'failed' ? <StatusLine tone="bad">{saved.message}</StatusLine> : null}
      </section>
    </>
  );
}
