// How a receptionist books (PANT-3416, D113), in plain words: "Ask me first" (`booking.mode` `hold`, the
// default) or "Book it straight away" (`book`). `booking.mode` is a protected setting: the change is sent with
// `settings.set`, which from the browser answers with a pending approval that a signed-in person approves
// right here (D110); the mode shown stays the one in force until then.
import { useId, useState } from 'react';
import { type CallResult, type Confirm, OperationError, type PendingApproval } from '../api/client';
import { ApproveHere } from '../app/ApproveHere';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';
import { WAITING } from '../wizard/Review';

const SETTING = 'booking.mode';

export type BookingChoice = 'hold' | 'book';

export const BOOKING_CHOICES: ReadonlyArray<{ value: BookingChoice; label: string; hint: string }> = [
  {
    value: 'hold',
    label: 'Ask me first',
    hint: 'A picked time waits for your yes under Inbox; nothing is booked and no invitation goes out until you approve.',
  },
  {
    value: 'book',
    label: 'Book it straight away',
    hint:
      'It books at once and the invitation goes out. In a meeting, only when the person confirmed their own email ' +
      'or is a verified inside person; everything else still waits for you. The daily limit, notice hours and ' +
      'screening questions still apply.',
  },
];

type Saved =
  | { kind: 'idle' }
  | { kind: 'saved' }
  | { kind: 'pending'; approval: PendingApproval }
  | { kind: 'failed'; message: string };

export function BookingMode({
  mode,
  save,
  changed,
}: {
  /** `booking.mode` as `settings.show` gives it: `off`, `hold` or `book`. */
  mode: string | null;
  save(value: BookingChoice, confirm: Confirm): Promise<CallResult<unknown>>;
  /** The change was approved here and took effect. */
  changed(): void;
}) {
  const current: BookingChoice | null = mode === 'hold' || mode === 'book' ? mode : null;
  const [choice, setChoice] = useState<BookingChoice>(current ?? 'hold');
  const [saved, setSaved] = useState<Saved>({ kind: 'idle' });
  const name = useId();

  const run = async (confirm: Confirm) => {
    try {
      const result = await save(choice, confirm);
      setSaved(result.kind === 'pending_approval' ? { kind: 'pending', approval: result.approval } : { kind: 'saved' });
    } catch (error) {
      setSaved({ kind: 'failed', message: error instanceof OperationError ? error.message : 'Not saved; try again.' });
    }
  };

  return (
    <section className="card settings-group" aria-label="Booking" data-group="booking-mode">
      <h2>Booking</h2>
      <p className="small muted" data-booking-mode={mode ?? 'unknown'}>
        {current
          ? `Now: ${BOOKING_CHOICES.find((c) => c.value === current)?.label}.`
          : 'Booking is off. Choosing one turns it on.'}{' '}
        A change takes effect only after a signed-in person approves it.
      </p>
      <fieldset className="choices">
        <legend className="visually-hidden">When someone picks a time</legend>
        {BOOKING_CHOICES.map((c) => (
          <label key={c.value} className="choice">
            <input
              type="radio"
              name={name}
              value={c.value}
              checked={choice === c.value}
              onChange={() => {
                setChoice(c.value);
                setSaved({ kind: 'idle' });
              }}
            />
            <span>
              <strong>{c.label}</strong>
              {c.value === 'hold' ? ' (default)' : ''}
              <span className="small muted"> {c.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <ConfirmButton label="Ask for approval" run={run} disabled={choice === current} />
      {saved.kind === 'saved' ? <StatusLine tone="ok">Saved</StatusLine> : null}
      {saved.kind === 'pending' ? (
        <div className="pending-approval" data-approval={saved.approval.id}>
          <StatusLine tone="warn">{WAITING}. Nothing changed yet.</StatusLine>
          <ApproveHere id={saved.approval.id} onApproved={changed} />
        </div>
      ) : null}
      {saved.kind === 'failed' ? <StatusLine tone="bad">{saved.message}</StatusLine> : null}
    </section>
  );
}

/** The setting above for one receptionist's settings, where it has one: the settings page itself names no setting. */
export function BookingSetting({
  settings,
  set,
  changed,
}: {
  settings: readonly { setting: string; value: unknown }[];
  set(key: string, value: string, confirm: Confirm): Promise<CallResult<unknown>>;
  changed(): void;
}) {
  const row = settings.find(({ setting }) => setting === SETTING);
  if (row === undefined) return null;
  const mode = row.value === null ? null : String(row.value);
  return (
    <BookingMode
      key={String(mode)}
      mode={mode}
      changed={changed}
      save={(value, confirm) => set(SETTING, value, confirm)}
    />
  );
}
