// Where callers are put through to, in plain words (PANT-3738, D152): who gets through, which phones ring, for how long,
// and what the caller hears when nobody takes the call. All of it decides where a stranger's call goes, so every change
// from the browser becomes a pending approval that a signed-in person decides right here (D41, D110). Numbers arrive
// masked; a typed one goes out once and is shown whole only in the approval.
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'wouter';
import { type CallResult, type Confirm, OperationError, type PendingApproval } from '../api/client';
import type { ForwardPhone, SettingsView } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { YourOwnPhone } from '../screens/YourOwnPhone';
import { RULES_PATH } from '../screens/YourRules';
import { WAITING } from '../wizard/Review';

const MOST = 3;
const RINGS = ['10', '15', '20', '25', '30', '45', '60'];

const THROUGH = [
  ['always_list', 'Only people on your always list', 'Everyone else leaves a message or picks a time.'],
  ['urgent', 'Your list, and anything urgent', 'Urgent as you wrote it in Your rules, and only in the urgent hours.'],
  ['fit', 'Your list, urgent calls, and anyone who fits', 'Your phone rings most often with this one.'],
  ['nobody', 'Nobody', 'Your phone never rings. Callers leave a message or pick a time.'],
] as const;
const UNANSWERED = [
  ['message', 'Go back to the caller', 'It says you could not take the call, then offers a time or takes a message.'],
  ['next', 'Try the next phone first', 'Then it goes back to the caller. Not every phone company can do this.'],
] as const;

type Saved =
  | { kind: 'idle' }
  | { kind: 'saved' }
  | { kind: 'pending'; approval: PendingApproval }
  | { kind: 'failed'; message: string };

const words = (error: unknown) => (error instanceof OperationError ? error.message : 'Not saved; try again.');

/** What came of a change: it waits for a yes here, it was refused, or it is saved. */
function Result({ saved, changed }: { saved: Saved; changed(): void }) {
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

function useSaved() {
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

type Set = (key: string, value: string, confirm: Confirm) => Promise<CallResult<unknown>>;

/** One setting as a list of choices, each with what it means. */
function Choices({
  setting,
  title,
  now,
  choices,
  set,
  changed,
  children,
}: {
  setting: string;
  title: string;
  now: string;
  choices: readonly (readonly [string, string, string])[];
  set: Set;
  changed(): void;
  children?: ReactNode;
}) {
  const [picked, setPicked] = useState(now);
  const { saved, run, clear } = useSaved();
  const name = useId();
  return (
    <section className="card settings-group" aria-label={title} data-setting={setting}>
      <h2>{title}</h2>
      {children}
      <fieldset className="choices">
        <legend className="visually-hidden">{title}</legend>
        {choices.map(([value, label, about]) => (
          <label className="choice" key={value}>
            <input
              type="radio"
              name={name}
              checked={picked === value}
              onChange={() => {
                setPicked(value);
                clear();
              }}
            />
            <span>
              <strong>{label}</strong>
              <span className="small muted"> {about}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {picked === now ? null : (
        <ConfirmButton
          label="Ask for approval"
          run={async (confirm) => {
            await run(() => set(setting, picked, confirm));
          }}
        />
      )}
      <Result saved={saved} changed={changed} />
    </section>
  );
}

interface Phone extends ForwardPhone {
  name: string;
}

function Phones({ slug }: { slug: string }) {
  const { client } = useServices();
  const [phones, setPhones] = useState<Phone[] | null | undefined>(undefined);
  const [own, setOwn] = useState<string | null>(null);
  const { saved, run, clear } = useSaved();
  const load = useCallback(async () => {
    const shown = await client.call('settings.forward.list', { slug });
    if (shown.kind !== 'done') return;
    setOwn(shown.data.own_phone);
    setPhones(
      shown.data.targets.map((one, index) => ({
        ...one,
        name: shown.untrusted[`targets[${index}].label`]?.text ?? one.id,
      })),
    );
  }, [client, slug]);
  useEffect(() => {
    load().catch(() => setPhones(null));
  }, [load]);
  if (phones === undefined) return <Loading what="phones" lines={3} />;
  if (phones === null) return <StatusLine tone="bad">The phones could not be read.</StatusLine>;

  const kept = (list: readonly Phone[]) => list.map(({ id }) => ({ id }));
  const send = (targets: readonly { id?: string; label?: string; number?: string; own?: true }[], abroad = false) =>
    run(() =>
      client.call(
        'settings.forward.set',
        { slug, targets, ...(abroad ? { abroad } : {}) },
        { confirm: async () => true },
      ),
    );
  const add = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const typed = new FormData(form);
    const one = {
      label: String(typed.get('label')).trim(),
      number: String(typed.get('number')).replace(/[\s().-]/g, ''),
    };
    void send([...kept(phones), one], typed.get('abroad') === 'on').then((went) => went && form.reset());
  };
  const changed = () => {
    clear();
    void load().catch(() => setPhones(null));
  };
  return (
    <section className="card settings-group" aria-label="Phones that ring" data-setting="handover.targets">
      <h2>Phones that ring</h2>
      <p className="small muted">
        The first one rings first. Whoever answers hears who is calling and why, and takes the call by pressing 1. The
        caller never hears a number.
      </p>
      {phones.length === 0 ? <StatusLine tone="warn">No phone yet, so nobody can be put through.</StatusLine> : null}
      <ol className="settings">
        {phones.map((phone) => (
          <li className="setting" key={phone.id}>
            <span className="setting-name">{phone.name}</span>{' '}
            <span className="setting-value">
              {phone.own ? 'Your own phone' : 'Number'}
              {phone.masked ? `, ${phone.masked}` : ''}
              {phone.reachable ? '' : ', skipped until you confirm it below'}
            </span>{' '}
            <Button
              variant="quiet"
              aria-label={`Remove ${phone.name}`}
              onClick={() => void send(kept(phones.filter(({ id }) => id !== phone.id)))}
            >
              Remove
            </Button>
          </li>
        ))}
      </ol>
      {own !== null && !phones.some((phone) => phone.own) && phones.length < MOST ? (
        <Button onClick={() => void send([{ own: true }, ...kept(phones)])}>Use my phone, {own}</Button>
      ) : null}
      {phones.length < MOST ? (
        <details>
          <summary>Add another number</summary>
          <form className="model-key" onSubmit={add} autoComplete="off">
            <label>
              <span className="small">What the assistant calls it, like “the owner” or “support”</span>
              <input className="field" name="label" required maxLength={60} />
            </label>
            <label>
              <span className="small">The number, with + and the country code</span>
              <input className="field" name="number" type="tel" required />
            </label>
            <label className="opt">
              <input type="checkbox" name="abroad" />
              <span className="opt-text">
                <span>It is in another country</span>
                <small>Your phone company may charge more for it.</small>
              </span>
            </label>
            <Button type="submit">Add this number</Button>
          </form>
        </details>
      ) : null}
      <Result saved={saved} changed={changed} />
    </section>
  );
}

export function PutThrough({
  slug,
  view,
  set,
  changed,
}: {
  slug: string;
  view: SettingsView;
  set: Set;
  changed(): void;
}) {
  const value = (name: string, fallback: string) =>
    String(view.settings.find(({ setting }) => setting === name)?.value ?? fallback);
  const rings = value('handover.ring_seconds', '25');
  const [seconds, setSeconds] = useState(rings);
  const ring = useSaved();
  const hours = value('house_rules.urgent_hours', '');
  return (
    <>
      <p className="small muted">A change here takes effect only after a signed-in person approves it.</p>
      <Choices
        setting="handover.through"
        title="Who gets through to you"
        now={value('handover.through', 'fit')}
        choices={THROUGH}
        set={set}
        changed={changed}
      >
        <p className="small muted">
          {hours ? `Urgent hours now: ${hours}. ` : ''}
          <Link href={RULES_PATH}>Change them in Your rules</Link>
        </p>
      </Choices>
      <Phones slug={slug} />
      <YourOwnPhone />
      <section className="card settings-group" aria-label="How long it rings" data-setting="handover.ring_seconds">
        <h2>How long it rings</h2>
        <label className="lbl">
          Each phone rings for
          <select
            className="field"
            value={seconds}
            onChange={(event) => {
              setSeconds(event.target.value);
              ring.clear();
            }}
          >
            {[...new Set([...RINGS, rings])].map((one) => (
              <option key={one} value={one}>
                {one} seconds
              </option>
            ))}
          </select>
        </label>
        <p className="small muted">
          Your own voicemail usually picks up after 25 to 30 seconds. A voicemail never takes the call, because it
          cannot press 1.
        </p>
        {seconds === rings ? null : (
          <ConfirmButton
            label="Ask for approval"
            run={async (confirm) => {
              await ring.run(() => set('handover.ring_seconds', seconds, confirm));
            }}
          />
        )}
        <Result saved={ring.saved} changed={changed} />
      </section>
      <Choices
        setting="handover.unanswered"
        title="When you decline or nobody answers"
        now={value('handover.unanswered', 'message')}
        choices={UNANSWERED}
        set={set}
        changed={changed}
      >
        <p className="small muted">A time is offered when booking is on. The caller is not asked again who they are.</p>
      </Choices>
    </>
  );
}
