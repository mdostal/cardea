// "Add a company" among the companies (s29-org-menu, PANT-3663, D140): a new Cardea on this computer, walled
// from this one. It starts empty, and its own setup opens on its own address. Shown only where the server says this
// browser may add one.
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { OperationError } from '../api/client';
import type { NewOrganisation } from '../api/person';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { NAME_MAX } from './RenameReceptionist';
import { useServices } from './services';

const leaveFor = (url: string) => window.location.assign(url);

function Made({ made }: { made: NewOrganisation }) {
  const open = (
    <a href={made.page} className="who-add who-away">
      Open the setup of {made.name}
    </a>
  );
  if (made.state === 'terminal')
    return (
      <div className="who-made">
        <StatusLine tone="info">
          {made.name} is made. This computer does not start it by itself: run this in a terminal here, then open its
          setup.
        </StatusLine>
        <pre className="who-command">
          <code>{made.command}</code>
        </pre>
        {open}
      </div>
    );
  return (
    <div className="who-made">
      <StatusLine tone={made.state === 'ready' ? 'ok' : 'info'}>
        {made.state === 'ready'
          ? `Opening the setup of ${made.name}.`
          : `${made.name} is starting. Open it in a moment.`}
      </StatusLine>
      {open}
    </div>
  );
}

export function AddOrganisation() {
  const { person, leave = leaveFor } = useServices();
  const [asking, setAsking] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [made, setMade] = useState<NewOrganisation | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  const id = useId();

  useEffect(() => {
    if (asking) input.current?.focus();
    else if (back.current) button.current?.focus();
    back.current = asking;
  }, [asking]);

  if (made) return <Made made={made} />;
  if (!asking)
    return (
      <button ref={button} type="button" className="who-add" onClick={() => setAsking(true)}>
        Add a company
      </button>
    );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const next = name.trim();
    if (next === '' || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const answer = await person.addOrganisation(next);
      setMade(answer);
      if (answer.state === 'ready') leave(answer.page);
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Not added. Try again.');
      setBusy(false);
    }
  };

  return (
    <form
      className="rename"
      onSubmit={(event) => void submit(event)}
      onKeyDown={(event) => {
        // Escape leaves the form, not the chooser around it.
        if (event.key !== 'Escape' || busy) return;
        event.preventDefault();
        event.stopPropagation();
        setAsking(false);
      }}
    >
      <label className="lbl" htmlFor={id}>
        Name of the company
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
        It gets a Cardea of its own on this computer, with its own receptionists, keys and memory. Nothing here is
        copied to it.
      </p>
      {busy ? <StatusLine tone="info">Making it. This can take half a minute.</StatusLine> : null}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      <div className="actions">
        <Button type="submit" disabled={busy || name.trim() === ''}>
          Add
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => setAsking(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
