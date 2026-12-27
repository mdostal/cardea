// Chooses the model and gives its key in the browser (D110). The key boxes are plain password boxes the page never
// reads into its state: the value goes from the box into one request, and the box is emptied.
import { type FormEvent, useEffect, useId, useState } from 'react';
import { OperationError } from '../api/client';
import type { ModelProvider } from '../api/person';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';

export const SAVE_KEY = 'Save and check';

export interface ModelKeyFormProps {
  /** The provider already chosen in setup: only its key is asked for. */
  adapter?: string;
  /** Runs once the model answered. */
  onReady(): void;
}

export function ModelKeyForm({ adapter, onReady }: ModelKeyFormProps) {
  const { person } = useServices();
  const base = useId();
  const [providers, setProviders] = useState<ModelProvider[] | null>(null);
  const [picked, setPicked] = useState(adapter ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    person.providers().then(
      (found) => {
        if (!live) return;
        setProviders(found);
        setPicked((now) => now || (found.find((one) => one.recommended) ?? found[0])?.adapter || '');
      },
      (error: unknown) => live && setProblem(error instanceof OperationError ? error.message : 'Not available here.'),
    );
    return () => {
      live = false;
    };
  }, [person]);

  const provider = providers?.find((one) => one.adapter === picked);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (provider === undefined || busy) return;
    const form = event.currentTarget;
    const typed = new FormData(form);
    const read = (name: string) => String(typed.get(name) ?? '').trim();
    const given = {
      adapter: provider.adapter,
      settings: Object.fromEntries(provider.fields.map(({ name }) => [name, read(`field-${name}`)])),
      keys: Object.fromEntries(
        provider.keys.map(({ name }) => [name, read(`key-${name}`)] as const).filter(([, value]) => value !== ''),
      ),
    };
    for (const box of form.querySelectorAll<HTMLInputElement>('input[type=password]')) box.value = '';
    setBusy(true);
    setProblem(null);
    try {
      const result = await person.giveModel(given);
      if (result.answers) onReady();
      else setProblem(`Saved, but the model did not answer: ${result.problem ?? 'no reason given'}`);
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Not saved. Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (providers === null) {
    return problem ? <StatusLine tone="bad">{problem}</StatusLine> : <p className="muted">Looking up the models...</p>;
  }
  return (
    <form className="model-key" onSubmit={save} autoComplete="off">
      {adapter === undefined ? (
        <label>
          <span className="small">Who runs the model</span>
          <select className="field" value={picked} disabled={busy} onChange={(event) => setPicked(event.target.value)}>
            {providers.map((one) => (
              <option key={one.adapter} value={one.adapter}>
                {one.title}
                {one.recommended ? ' (recommended)' : ''}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {provider?.fields.map((field) => (
        <label key={`${provider.adapter}-${field.name}`}>
          <span className="small">{field.label}</span>
          <input className="field" name={`field-${field.name}`} defaultValue={field.usual ?? ''} disabled={busy} />
        </label>
      ))}
      {provider?.keys.map((key) => (
        <label key={`${provider.adapter}-${key.name}`}>
          <span className="small">
            {provider.title} {key.label}
            {key.required ? '' : ' (only if it needs one)'}
          </span>
          <input
            className="field"
            type="password"
            name={`key-${key.name}`}
            autoComplete="off"
            spellCheck={false}
            required={key.required}
            disabled={busy}
            aria-describedby={`${base}-note`}
          />
        </label>
      ))}
      {provider?.keys
        .filter((key) => key.link !== undefined)
        .map((key) => (
          <p key={`${provider.adapter}-${key.name}-link`} className="small">
            No key yet?{' '}
            <a href={key.link} target="_blank" rel="noopener noreferrer">
              Make one at {provider.title}
            </a>{' '}
            (opens a new tab), then paste it here.
          </p>
        ))}
      <p id={`${base}-note`} className="small muted">
        The key is kept on the machine Cardea runs on. It is never shown again, here or anywhere.
      </p>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      <Button type="submit" disabled={busy || provider === undefined}>
        {busy ? 'Checking...' : SAVE_KEY}
      </Button>
    </form>
  );
}
