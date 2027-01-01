// The devices of an address with several companies (s51-swap): one list for all of them, and one Remove that ends a
// device everywhere. A company that is not running then is told as soon as it is back; the device cannot get in
// meanwhile, because the address itself no longer knows it.
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Door, DoorDevice } from '../api/door';
import { useServices } from '../app/services';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';
import { OWN_APP_NOTIFIES } from '../notify/permission';
import { useStep, words } from './step';

/** How often the list is read again while a company still has to be told. */
export const OWED_POLL_MS = 5_000;
const LABEL_MAX = 64;

function day(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleString();
}

const listed = (names: readonly string[]) =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const toldLater = (names: readonly string[]) =>
  `${listed(names)} ${names.length === 1 ? 'is' : 'are'} not running and will be told as soon as ${names.length === 1 ? 'it is' : 'they are'} back.`;

function Rename({ one, door, onDone }: { one: DoorDevice; door: Door; onDone(saved: boolean): void }) {
  const [label, setLabel] = useState(one.label);
  const { busy, problem, run } = useStep();
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next = label.trim();
    if (next === '') return;
    void run(async () => {
      if (next !== one.label) await door.rename(one.id, next);
      onDone(next !== one.label);
    });
  };
  return (
    <form
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onDone(false);
      }}
    >
      <label className="lbl" htmlFor={id}>
        New name for {one.label}
      </label>
      <input
        ref={input}
        id={id}
        className="field"
        autoComplete="off"
        maxLength={LABEL_MAX}
        value={label}
        disabled={busy}
        onChange={(event) => setLabel(event.target.value)}
      />
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      <div className="actions">
        <Button type="submit" disabled={busy || label.trim() === ''}>
          Save
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => onDone(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function SharedDevices({ door }: { door: Door }) {
  const { session } = useServices();
  const [devices, setDevices] = useState<readonly DoorDevice[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setDevices(await door.devices());
      setFailure(null);
    } catch (error) {
      setFailure(words(error));
    }
  }, [door]);
  useEffect(() => void load(), [load]);

  const owed = devices?.some((one) => one.owed.length > 0) === true;
  useEffect(() => {
    if (!owed) return;
    const timer = setInterval(() => void load(), OWED_POLL_MS);
    return () => clearInterval(timer);
  }, [owed, load]);

  const remove = (one: DoorDevice) => async (confirm: (text: string) => Promise<boolean>) => {
    const text = one.this_one
      ? 'Remove this device from every company? You are signed out here at once.'
      : `Remove ${one.label} from every company? It is signed out at once, and what it has open ends.`;
    if (!(await confirm(text))) return;
    setDone(null);
    try {
      const later = await door.remove(one.id);
      if (one.this_one) return session.clear();
      setDone(`${one.label} is removed.${later.length > 0 ? ` ${toldLater(later)} It cannot get in meanwhile.` : ''}`);
    } catch (error) {
      setFailure(words(error));
      return;
    }
    await load();
  };

  return (
    <section aria-labelledby="screen-title">
      <h1 id="screen-title">Devices</h1>
      <p className="muted">
        The browsers and phones signed in here. Each one opens all your companies, and Remove ends it in all of them.
      </p>
      {done ? <StatusLine tone="ok">{done}</StatusLine> : null}
      {failure ? <StatusLine tone="bad">{failure}</StatusLine> : null}
      {devices === null ? null : (
        <ul className="devices">
          {devices.map((one) => (
            <li key={one.id} className="card" aria-label={one.label}>
              <h2>
                {one.label}
                {one.this_one ? <span className="small muted"> (this device)</span> : null}
              </h2>
              {one.owed.length > 0 ? (
                <StatusLine tone="info">Removed. {toldLater(one.owed)}</StatusLine>
              ) : (
                <>
                  <p className="small muted">
                    Signed in {day(one.created_at)} · last used {day(one.last_used_at)}
                  </p>
                  {renaming === one.id ? (
                    <Rename
                      one={one}
                      door={door}
                      onDone={(saved) => {
                        setRenaming(null);
                        if (saved) void load();
                      }}
                    />
                  ) : (
                    <>
                      <Button
                        variant="secondary"
                        aria-label={`Rename ${one.label}`}
                        onClick={() => setRenaming(one.id)}
                      >
                        Rename
                      </Button>
                      <ConfirmButton label={`Remove ${one.label}`} short="Remove" variant="danger" run={remove(one)} />
                    </>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <section className="card" aria-labelledby="another-device">
        <h2 id="another-device">Add a device</h2>
        <p>
          Open this address on it and type a one-time code. The code is made on the computer Cardea runs on, never on a
          device that is signed in.
        </p>
        <AtATerminal command="cardea door code">
          <p className="small muted">On that computer. It works once and lets the device into all your companies.</p>
        </AtATerminal>
      </section>
      <p className="small muted">{OWN_APP_NOTIFIES} Links in messages also open that company's own page.</p>
    </section>
  );
}
