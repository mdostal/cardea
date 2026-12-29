// Changes what the operator calls a receptionist (PANT-3519), in the menu at the top and in its settings. An empty
// name is the usual one, who answers and what it does. Nothing a caller hears changes.
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { OperationError } from '../api/client';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { type Receptionist, useReceptionists } from './receptionists';
import { useServices } from './services';

/** As the operation: at most 60 characters. */
export const NAME_MAX = 60;

export function RenameReceptionist({ one, onDone }: { one: Receptionist; onDone(saved: boolean): void }) {
  const { client } = useServices();
  const { reload } = useReceptionists();
  const [name, setName] = useState(one.name);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const save = async (next: string) => {
    setBusy(true);
    setProblem(null);
    try {
      await client.call('receptionist.rename', { slug: one.slug, name: next });
      await reload();
      onDone(true);
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Not saved. Try again.');
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next = name.trim();
    if (next === one.name) onDone(false);
    else if (next !== '') void save(next);
  };

  return (
    <form
      className="rename"
      onSubmit={submit}
      onKeyDown={(event) => {
        // Escape leaves the form, not the chooser around it.
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onDone(false);
      }}
    >
      <label className="lbl" htmlFor={id}>
        New name for {one.name}
      </label>
      <input
        ref={input}
        id={id}
        className="field"
        autoComplete="off"
        maxLength={NAME_MAX}
        value={name}
        disabled={busy}
        aria-describedby={`${id}-help`}
        onChange={(event) => setName(event.target.value)}
      />
      <p id={`${id}-help`} className="small muted">
        Only you and people signed in here see it. Callers never hear it.
      </p>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      <div className="actions">
        <Button type="submit" disabled={busy || name.trim() === ''}>
          Save
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => onDone(false)}>
          Cancel
        </Button>
        {one.named ? (
          <Button variant="quiet" disabled={busy} onClick={() => void save('')}>
            Use the usual name
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** The name in the receptionist's own settings. */
export function NameSetting({ slug }: { slug: string }) {
  const { list } = useReceptionists();
  const [editing, setEditing] = useState(false);
  const one = list?.find((r) => r.slug === slug);
  const button = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  useEffect(() => {
    if (!editing && back.current) button.current?.focus();
    back.current = editing;
  }, [editing]);
  if (!one) return null;
  return (
    <section className="card settings-group" aria-label="Name">
      <h2>Name</h2>
      {editing ? (
        <RenameReceptionist one={one} onDone={() => setEditing(false)} />
      ) : (
        <>
          <p>
            <strong>{one.name}</strong>
          </p>
          <p className="small muted">What this receptionist is called in Cardea. Callers never hear it.</p>
          <div className="actions">
            <Button ref={button} variant="secondary" onClick={() => setEditing(true)}>
              Rename
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
