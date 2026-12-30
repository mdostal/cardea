// The plan beside the setup chat (PANT-3394): the draft as it stands, every part of it editable. A change shows at
// once and is sent in order behind the others (PANT-3515, plan-edits.ts); a field is sent when it is left.
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import type { SetupChatEdit, SetupRoleKind } from '../api/operations';
import { isPersonal, PERSONAL } from '../app/whom';
import { Button } from '../components/Button';
import type { DrawnChat, Keyed, PlanChange } from './plan-edits';
import type { PlanAssistant, PlanRole, PlanValue } from './view';

/** What a role is called on the page. */
export const KIND_LABELS: Readonly<Record<SetupRoleKind, string>> = {
  'external-receptionist': 'Answers people who call',
  'general-screener': 'Screens calls from strangers',
  sales: 'Talks with possible customers',
  'internal-assistant': 'Helps your own team',
};

type Change = (change: PlanChange) => void;
type Save = (edit: SetupChatEdit) => void;

/**
 * Says a value is a guess. Once a guess is changed the words go but keep their place, so leaving a field never moves
 * the button the pointer is on (PANT-3515).
 */
function Guess({ value }: { value: { source: string } | null }) {
  const guess = value?.source === 'assumed';
  const was = useRef(guess);
  if (guess) was.current = true;
  if (!guess && !was.current) return null;
  return (
    <span
      className="small muted"
      aria-hidden={guess ? undefined : true}
      style={guess ? undefined : { visibility: 'hidden' }}
    >
      {' '}
      (my guess, change it if you like)
    </span>
  );
}

/** One line of the draft. What is being typed is never replaced by a draft that arrives meanwhile. */
function Field({
  label,
  value,
  placeholder,
  max,
  disabled,
  required = false,
  onSave,
  onText,
}: {
  label: string;
  value: PlanValue | null;
  placeholder?: string;
  max: number;
  disabled: boolean;
  /** It can be changed but not emptied: left empty, the old text comes back. */
  required?: boolean;
  onSave(text: string): void;
  /** What the box holds now, typed or not. */
  onText?(text: string): void;
}) {
  const id = useId();
  const kept = value?.text ?? '';
  const [text, setText] = useState(kept);
  const typing = useRef(false);
  useEffect(() => {
    if (!typing.current) setText(kept);
  }, [kept]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: told only when the text changes
  useEffect(() => onText?.(text), [text]);
  const leave = () => {
    typing.current = false;
    if (text.trim() === kept || (required && text.trim() === '')) setText(kept);
    else onSave(text.trim());
  };
  return (
    <div className="plan-field">
      <label className="small" htmlFor={id}>
        {label}
        <Guess value={value} />
      </label>
      <input
        id={id}
        className="field"
        autoComplete="off"
        maxLength={max}
        placeholder={placeholder}
        disabled={disabled}
        value={text}
        onChange={(event) => {
          typing.current = true;
          setText(event.target.value);
        }}
        onBlur={leave}
        onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
    </div>
  );
}

const nameOf = (one: PlanAssistant): string => one.name?.text ?? 'No name yet';

function Assistant({
  one,
  frozen,
  save,
  onName,
}: {
  one: PlanAssistant;
  frozen: boolean;
  save: Save;
  onName(text: string): void;
}) {
  const edit = (part: 'name' | 'manner' | 'character') => (text: string) =>
    save({ what: 'assistant', id: one.id, [part]: text });
  return (
    <li className="card" data-part={one.id}>
      <Field label="Name" value={one.name} max={60} required disabled={frozen} onSave={edit('name')} onText={onName} />
      <Field
        label="How it comes across"
        value={one.manner}
        placeholder="Warm and brief"
        max={120}
        disabled={frozen}
        onSave={edit('manner')}
      />
      <Field
        label="Who it is (optional)"
        value={one.character}
        max={300}
        disabled={frozen}
        onSave={edit('character')}
      />
      {frozen ? null : (
        <Button
          variant="secondary"
          aria-label={`Take out ${nameOf(one)}`}
          onClick={() => save({ what: 'assistant', id: one.id, remove: true })}
        >
          Take out
        </Button>
      )}
    </li>
  );
}

function Role({
  role,
  assistants,
  frozen,
  save,
  change,
}: {
  role: PlanRole;
  assistants: readonly Keyed<PlanAssistant>[];
  frozen: boolean;
  save: Save;
  change: Change;
}) {
  const id = useId();
  const may = role.assistants;
  const nameIn = (one: string) => {
    const found = assistants.find((assistant) => assistant.id === one);
    return found ? nameOf(found) : one;
  };
  return (
    <li className="card" data-part={role.id}>
      <div className="plan-field">
        <label className="small" htmlFor={`${id}-kind`}>
          What it does
          <Guess value={role.kindSource === null ? null : { source: role.kindSource }} />
        </label>
        <select
          id={`${id}-kind`}
          className="field"
          disabled={frozen}
          value={role.kind ?? ''}
          onChange={(event) => save({ what: 'role', id: role.id, kind: event.target.value as SetupRoleKind })}
        >
          {role.kind === null ? <option value="">Choose one</option> : null}
          {Object.entries(KIND_LABELS).map(([kind, label]) => (
            <option key={kind} value={kind}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <Field
        label="In your words (optional)"
        value={role.job}
        max={280}
        disabled={frozen}
        onSave={(job) => save({ what: 'role', id: role.id, job })}
      />
      <fieldset disabled={frozen}>
        <legend className="small">Who may do this</legend>
        {assistants.length === 0 ? <p className="small muted">Add an assistant first.</p> : null}
        {assistants.map((one) => (
          <label key={one.key} className="plan-check">
            <input
              type="checkbox"
              checked={may.includes(one.id)}
              onChange={(event) => change({ kind: 'tick', role: role.id, assistant: one.id, on: event.target.checked })}
            />
            {nameOf(one)}
          </label>
        ))}
        {may.length > 1 ? (
          <div className="plan-field">
            <label className="small" htmlFor={`${id}-first`}>
              Who normally does it
            </label>
            <select
              id={`${id}-first`}
              className="field"
              value={may[0]}
              onChange={(event) => change({ kind: 'first', role: role.id, assistant: event.target.value })}
            >
              {may.map((one) => (
                <option key={one} value={one}>
                  {nameIn(one)}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </fieldset>
      {frozen ? null : (
        <Button
          variant="secondary"
          aria-label={`Take out ${role.kind ? KIND_LABELS[role.kind] : 'this job'}`}
          onClick={() => save({ what: 'role', id: role.id, remove: true })}
        >
          Take out
        </Button>
      )}
    </li>
  );
}

export function Plan({ chat, change }: { chat: DrawnChat; change: Change }) {
  const save: Save = (edit) => change({ kind: 'edit', edit });
  // Once Create made or asked for a part, it is changed under Settings, not here.
  const frozen = new Set(chat.made.filter((one) => one.state !== 'not_made').map((one) => one.id));
  // A name being typed counts: the button stays usable, so clicking it both saves the name and adds (PANT-3515).
  const [typed, setTyped] = useState<Readonly<Record<string, boolean>>>({});
  const nameless = chat.assistants.some((one) => one.name === null && typed[one.key] !== true);
  const onName = (key: string) => (text: string) =>
    setTyped((before) => (before[key] === (text.trim() !== '') ? before : { ...before, [key]: text.trim() !== '' }));
  return (
    <section className="plan" aria-labelledby="plan-title">
      <h2 id="plan-title">Your plan</h2>
      <p className="small muted">
        {frozen.size > 0
          ? 'What is made is changed under Settings from now on.'
          : 'It fills in while you talk. Change anything here at any time.'}
      </p>
      <Field
        label="Your company, or Personal"
        value={chat.company}
        max={60}
        required
        disabled={frozen.size > 0}
        onSave={(name) => save({ what: 'company', name })}
      />
      {frozen.size > 0 || isPersonal(chat.company?.text ?? '') ? null : (
        <Button variant="quiet" onClick={() => save({ what: 'company', name: PERSONAL })}>
          It is personal, not for a company
        </Button>
      )}
      <h3>Assistants</h3>
      {chat.assistants.length === 0 ? <p className="small muted">None yet.</p> : null}
      <ul className="plan-parts" aria-label="Assistants">
        {chat.assistants.map((one) => (
          <Assistant key={one.key} one={one} frozen={frozen.has(one.id)} save={save} onName={onName(one.key)} />
        ))}
      </ul>
      <Button variant="secondary" disabled={nameless} onClick={() => save({ what: 'assistant' })}>
        Add an assistant
      </Button>
      <h3>What they do</h3>
      {chat.roles.length === 0 ? <p className="small muted">Nothing yet.</p> : null}
      <ul className="plan-parts" aria-label="What they do">
        {chat.roles.map((role) => (
          <Role
            key={role.key}
            role={role}
            assistants={chat.assistants}
            frozen={frozen.has(role.id)}
            save={save}
            change={change}
          />
        ))}
      </ul>
      <Button variant="secondary" onClick={() => save({ what: 'role' })}>
        Add something to do
      </Button>
      {chat.later.length === 0 ? null : (
        <>
          <h3>For later</h3>
          <p className="small muted">
            You asked for these, but this install does not do them yet. Create leaves them out.
          </p>
          <ul aria-label="For later">
            {chat.later.map((text) => (
              <li key={text} className="small">
                {text}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
