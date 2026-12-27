// Gives a receptionist's carrier, calendar, joiner or channel key in the browser (D110, PANT-3412). Each box says in
// one sentence what the key is and links to where to get it, both from the adapter. The boxes are plain password
// boxes the page never reads into its state: the value goes from the box into one request, and the box is emptied.
// A wrong key is refused with the provider's plain words and is typed again in the same box.
import { type FormEvent, useEffect, useId, useState } from 'react';
import { OperationError } from '../api/client';
import type { AdapterKeys, KeyField } from '../api/person';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';

export const SAVE_ADAPTER_KEY = 'Save key';
export const WHERE_TO_GET_IT = 'Where to get it';
export const KEY_KEPT = 'The key is kept on the machine Cardea runs on. It is never shown again, here or anywhere.';

/** The password boxes for some keys, each with its sentence and link. Field names are `key-<NAME>`. */
export function KeyBoxes({ title, keys, disabled }: { title: string; keys: readonly KeyField[]; disabled: boolean }) {
  const base = useId();
  return (
    <>
      {keys.map((key) => (
        <div key={key.name} className="key-box">
          <label>
            <span className="small">
              {[title, key.label].filter(Boolean).join(' ')}
              {key.required ? '' : ' (only if you use it)'}
            </span>
            <input
              className="field"
              type="password"
              name={`key-${key.name}`}
              autoComplete="off"
              spellCheck={false}
              required={key.required}
              disabled={disabled}
              placeholder={key.looks_like}
              aria-describedby={`${base}-${key.name}`}
            />
          </label>
          <p id={`${base}-${key.name}`} className="small muted">
            {key.about}
            {key.link ? (
              <>
                {' '}
                <a href={key.link} target="_blank" rel="noopener noreferrer">
                  {WHERE_TO_GET_IT}
                </a>
              </>
            ) : null}
          </p>
        </div>
      ))}
    </>
  );
}

/** Reads the typed keys out of a form, leaves out empty ones, and empties every password box. */
export function takeKeys(form: HTMLFormElement, keys: readonly KeyField[]): Record<string, string> {
  const typed = new FormData(form);
  const taken = Object.fromEntries(
    keys.map(({ name }) => [name, String(typed.get(`key-${name}`) ?? '').trim()] as const).filter(([, v]) => v !== ''),
  );
  for (const box of form.querySelectorAll<HTMLInputElement>('input[type=password]')) box.value = '';
  return taken;
}

export interface AdapterKeyFormProps {
  /** The receptionist the key belongs to. */
  receptionist: string;
  adapter: string;
  /** The terminal command that gives the same key: the second way, never the only one. Left out when there is none. */
  command?: string;
  /** Runs once the keys are stored. */
  onStored(): void;
}

export function AdapterKeyForm({ receptionist, adapter, command, onStored }: AdapterKeyFormProps) {
  const { person } = useServices();
  const [found, setFound] = useState<AdapterKeys | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [stored, setStored] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    person.adapterKeys(receptionist, adapter).then(
      (keys) => live && setFound(keys.keys.length > 0 ? keys : null),
      // Not one this page takes (or the demo): the terminal command stays.
      () => live && setFound(null),
    );
    return () => {
      live = false;
    };
  }, [person, receptionist, adapter]);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!found || busy) return;
    const keys = takeKeys(event.currentTarget, found.keys);
    setBusy(true);
    setProblem(null);
    try {
      const result = await person.giveKeys(receptionist, adapter, keys);
      setStored(result.checked ? 'Saved and checked.' : (result.note ?? 'Saved.'));
      onStored();
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Not saved. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const terminal =
    command === undefined ? null : (
      <p className="small muted">
        Or at a terminal on the machine that runs Cardea: <code>{command}</code>
      </p>
    );
  if (found === undefined) return <p className="muted">Looking up the key...</p>;
  if (found === null && command === undefined) return <p className="small">The key cannot be given on this page.</p>;
  if (found === null) {
    return (
      <p className="small">
        At a terminal on the machine that runs Cardea: <code>{command}</code>
      </p>
    );
  }
  if (stored !== null) return <StatusLine tone="ok">{`${found.title}: ${stored}`}</StatusLine>;
  return (
    <form className="model-key adapter-key" data-adapter={adapter} onSubmit={save} autoComplete="off">
      <KeyBoxes title={found.title} keys={found.keys} disabled={busy} />
      <p className="small muted">{KEY_KEPT}</p>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      <Button type="submit" disabled={busy} aria-label={`${SAVE_ADAPTER_KEY}: ${found.title}`}>
        {busy ? 'Checking...' : SAVE_ADAPTER_KEY}
      </Button>
      {terminal}
    </form>
  );
}
