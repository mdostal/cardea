// Who answers (PANT-3532): make a copy with another voice, put another assistant on a role now, or let several take
// turns, a week each. Every change of a role is `roles.assign` and waits for the person's yes on this page.
import { useId, useState } from 'react';
import { Link } from 'wouter';
import { OperationError } from '../api/client';
import type { RoleAssignInput, RolePairing } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import type { AssistantRow } from '../screens/Characters';
import { wallCrossings, wallWarning } from '../screens/Roles';
import { Fold, useUnsaved } from './Fold';

/** `ticked` answers `role`: one of them always, or all of them, a week each in turn. */
export function assignmentOf(role: RolePairing, ticked: readonly string[], weekly: boolean): RoleAssignInput {
  const [first = role.default_assistant] = ticked;
  const answering = ticked.includes(role.default_assistant) && weekly ? role.default_assistant : first;
  // The others the role allowed stay allowed: a line or an invitation may name one of them.
  const allowed = [...new Set([role.default_assistant, ...role.allowed, ...ticked])].filter((one) => one !== answering);
  const base = { role: role.role, audience: role.audience, default_assistant: answering, allowed };
  return weekly && ticked.length > 1
    ? {
        ...base,
        pick: 'mix',
        weights: Object.fromEntries(ticked.map((one) => [one, 1])),
        keep_per_contact: false,
        turn: 'week',
      }
    : { ...base, pick: 'one', keep_per_contact: true };
}

export function WhoPart({
  assistants,
  roles,
  role,
  canCopy,
  onCopy,
  onChanged,
}: {
  assistants: AssistantRow[];
  roles: RolePairing[];
  /** The role this page came from. */
  role: RolePairing;
  canCopy: boolean;
  onCopy(): void;
  onChanged(): void;
}) {
  const { client } = useServices();
  const base = useId();
  const running = role.mix?.turn === 'week' ? Object.keys(role.mix.weights) : [role.default_assistant];
  const [weekly, setWeekly] = useState(role.mix?.turn === 'week');
  const [ticked, setTicked] = useState<string[]>(running);
  const [asked, setAsked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // What is stored changed under the page (an approval): start again from it. Done while drawing, so
  // a tick made just as the page appears is not undone.
  const stored = JSON.stringify(running);
  const [tickedFrom, setTickedFrom] = useState(stored);
  if (tickedFrom !== stored) {
    setTickedFrom(stored);
    setTicked(running);
  }

  const input = assignmentOf(role, ticked, weekly);
  const crossings = wallCrossings(input, roles);
  const nameOf = (slug: string) => assistants.find((one) => one.slug === slug)?.name?.text ?? slug;
  const untouched = weekly === (role.mix?.turn === 'week') && [...ticked].sort().join() === [...running].sort().join();
  const same = untouched && !(role.pick === 'mix' && role.mix?.turn !== 'week');
  useUnsaved('who', !untouched || asked !== null);
  const ready = weekly ? ticked.length > 1 : ticked.length === 1;

  const ask = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await client.call('roles.assign', input);
      if (result.kind === 'pending_approval') setAsked(result.approval.id);
      else onChanged();
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Could not ask for the change. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Fold part="who" title="Who answers" now={running.map(nameOf).join(', ')}>
      <section className="custom-part" aria-labelledby="who-title">
        <header>
          <h2 id="who-title">Who answers</h2>
          {assistants.length > 1 ? (
            <p className="muted">Several assistants can share the same job. What the job may do stays the same.</p>
          ) : (
            <p>
              {nameOf(role.default_assistant)} answers. <Link href="/roles">Change</Link>
            </p>
          )}
        </header>
        <div className="row">
          <Button variant="secondary" disabled={!canCopy} onClick={onCopy}>
            Make a copy with another voice
          </Button>
        </div>
        {assistants.length > 1 && role.pick === 'mix' && role.mix?.turn !== 'week' ? (
          <p className="small">
            Calls are shared by chance now. Choosing here replaces that. Finer settings are under Assistants.
          </p>
        ) : null}
        {assistants.length > 1 ? (
          <>
            <label className="custom-switch">
              <input
                type="checkbox"
                checked={weekly}
                disabled={asked !== null}
                onChange={(event) => {
                  setWeekly(event.target.checked);
                  if (!event.target.checked) setTicked((now) => now.slice(0, 1));
                }}
              />
              <span>
                <strong>Take turns, a week each</strong>
                <span className="small muted">Changes every Monday.</span>
              </span>
            </label>
            <fieldset className="custom-who" disabled={asked !== null}>
              <legend>{weekly ? 'Who takes a turn' : 'Who answers now'}</legend>
              {assistants.map((one) => (
                <label key={one.slug}>
                  <input
                    type={weekly ? 'checkbox' : 'radio'}
                    name={`${base}-who`}
                    checked={ticked.includes(one.slug)}
                    onChange={(event) =>
                      setTicked((now) =>
                        !weekly
                          ? [one.slug]
                          : event.target.checked
                            ? [...now, one.slug]
                            : now.filter((other) => other !== one.slug),
                      )
                    }
                  />
                  <span>
                    {nameOf(one.slug)}
                    {one.voice ? <span className="small muted"> speaks as {one.voice.voice}</span> : null}
                  </span>
                </label>
              ))}
            </fieldset>
            {crossings.length > 0 && !same ? (
              <StatusLine tone="warn">{wallWarning(role.role, crossings)}</StatusLine>
            ) : null}
            {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
            {asked ? (
              <ApproveHere
                id={asked}
                label="who answers"
                onApproved={() => {
                  setAsked(null);
                  onChanged();
                }}
                onRefused={() => setAsked(null)}
              />
            ) : (
              <Button className="custom-go" disabled={busy || same || !ready} onClick={() => void ask()}>
                {weekly ? 'Start taking turns' : 'Swap now'}
              </Button>
            )}
          </>
        ) : null}
      </section>
    </Fold>
  );
}
