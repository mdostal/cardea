// The Roles screen (PANT-3388): which assistants answer for the selected role. Tick the assistants, choose
// the default, answer with one, share calls in a weighted mix (1 to 100 each) and keep the same assistant for a
// returning caller, or let them take turns, a week each (PANT-3614: the turns live here, not on Customize). This
// is the one home of who does a role; who answers one number is on that number's card. `/roles?role=<slug>`
// opens one role, so another page can lead here.
//
// A browser never stores a pairing: `roles.assign` from here is always a pending approval that the
// signed-in person decides on this page (D110). A change that would put one assistant on both
// sides of the wall shows the warning first. The screen can only see the roles this session may reach, so
// the approval itself, which sees every role, has the final word on the warning.
// Assistant names and manner are operator text and are rendered as plain text, never as HTML.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearch } from 'wouter';
import type { PendingApproval } from '../api/client';
import {
  type AssistantRow,
  type RoleAssignInput,
  type RolePairing,
  type Untrusted,
  untrustedAt,
} from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useNameOf } from '../app/receptionists';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { customizePath } from '../customize/paths';
import { ThinksWith } from '../thinking/ThinkingPart';
import { Customize } from './Customize';
import { ThreeWords } from './ThreeWords';

export const MAX_WEIGHT = 100;

interface Loaded {
  roles: RolePairing[];
  assistants: AssistantRow[];
  untrusted: Untrusted;
}

interface Draft {
  ticked: string[];
  defaultAssistant: string;
  /** `week`: each ticked assistant has its week in turn, changing every Monday. */
  pick: 'one' | 'mix' | 'week';
  /** As typed, so a half-typed number is not lost; checked before sending. */
  weights: Record<string, string>;
  keepPerContact: boolean;
}

function draftOf(pairing: RolePairing): Draft {
  const ticked = [...new Set([pairing.default_assistant, ...pairing.allowed])];
  return {
    ticked,
    defaultAssistant: pairing.default_assistant,
    pick: pairing.pick === 'mix' && pairing.mix?.turn === 'week' ? 'week' : pairing.pick,
    weights: Object.fromEntries(ticked.map((a) => [a, String(pairing.mix?.weights[a] ?? 1)])),
    keepPerContact: pairing.mix?.keep_per_contact ?? true,
  };
}

/** The assistants that would answer both outside and inside after this change (mirrors the server's check). */
export function wallCrossings(
  next: Pick<RolePairing, 'role' | 'audience' | 'default_assistant' | 'allowed'>,
  all: readonly RolePairing[],
): string[] {
  const holders = new Map<string, Set<string>>();
  for (const pairing of [...all.filter((p) => p.role !== next.role), next]) {
    for (const assistant of new Set([pairing.default_assistant, ...pairing.allowed])) {
      const sides = holders.get(assistant) ?? new Set<string>();
      sides.add(pairing.audience);
      holders.set(assistant, sides);
    }
  }
  return [...new Set([next.default_assistant, ...next.allowed])].filter((a) => holders.get(a)?.size === 2);
}

export function wallWarning(role: string, crossings: readonly string[]): string {
  return `With this change to ${role}, assistant ${crossings.join(', ')} would answer both for people outside and for the team. It reads nothing internal on an outside call and never says it holds other roles, but callers on both sides hear the same name and manner.`;
}

/** The input to send, or why it cannot be sent yet. */
export function assignInput(role: RolePairing, draft: Draft): { input: RoleAssignInput } | { problem: string } {
  if (draft.ticked.length === 0) return { problem: 'Tick at least one assistant.' };
  if (!draft.ticked.includes(draft.defaultAssistant))
    return { problem: 'Choose the usual one among the ticked assistants.' };
  const allowed = draft.ticked.filter((a) => a !== draft.defaultAssistant);
  const input: RoleAssignInput = {
    role: role.role,
    audience: role.audience,
    default_assistant: draft.defaultAssistant,
    allowed,
    pick: draft.pick === 'one' ? 'one' : 'mix',
    keep_per_contact: draft.keepPerContact,
  };
  if (draft.pick === 'one') return { input };
  if (draft.pick === 'week') {
    if (draft.ticked.length < 2) return { problem: 'Taking turns needs at least two ticked assistants.' };
    return {
      input: {
        ...input,
        pick: 'mix',
        weights: Object.fromEntries(draft.ticked.map((a) => [a, 1])),
        keep_per_contact: false,
        turn: 'week',
      },
    };
  }
  if (draft.ticked.length < 2) return { problem: 'Sharing calls needs at least two ticked assistants.' };
  const weights: Record<string, number> = {};
  for (const assistant of draft.ticked) {
    const typed = (draft.weights[assistant] ?? '').trim();
    const weight = Number(typed);
    if (!/^\d+$/.test(typed) || weight < 1 || weight > MAX_WEIGHT) {
      return { problem: `The share for ${assistant} must be a whole number from 1 to ${MAX_WEIGHT}.` };
    }
    weights[assistant] = weight;
  }
  return { input: { ...input, weights } };
}

/** `/roles`, and `/roles/<assistant>/customize` for one assistant's voice, persona and character (PANT-3532). */
export function Roles() {
  const { assistant, part } = useParams<{ assistant?: string; part?: string }>();
  return assistant && part === 'customize' ? <Customize key={assistant} assistant={assistant} /> : <WhoAnswers />;
}

function WhoAnswers() {
  const { client } = useServices();
  const selection = useSelection();
  const asked = new URLSearchParams(useSearch()).get('role');
  const slug = asked || selection.slug;
  const nameOf = useNameOf();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingApproval | null>(null);
  const [stored, setStored] = useState<{ warning: string | null } | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const [roles, assistants] = await Promise.all([
        client.call('roles.show', {}),
        client.call('assistants.list', {}),
      ]);
      if (roles.kind !== 'done' || assistants.kind !== 'done') {
        setError('Could not load the roles.');
        return;
      }
      setLoaded({ roles: roles.data.roles, assistants: assistants.data.assistants, untrusted: assistants.untrusted });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the roles.');
    } finally {
      setBusy(false);
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  const role = loaded?.roles.find((r) => r.role === slug) ?? null;

  useEffect(() => {
    setDraft(role ? draftOf(role) : null);
    setPending(null);
    setStored(null);
  }, [role]);

  const check = useMemo(() => (role && draft ? assignInput(role, draft) : null), [role, draft]);
  const crossings = useMemo(
    () => (loaded && check && 'input' in check ? wallCrossings(check.input, loaded.roles) : []),
    [loaded, check],
  );

  if (!slug) {
    return (
      <section className="stack">
        <h1>Assistants</h1>
        <ThreeWords />
        <EmptyState title="No receptionist selected">Choose a receptionist in the top bar.</EmptyState>
      </section>
    );
  }

  const send = async () => {
    if (!check || !('input' in check)) return;
    setBusy(true);
    setError(null);
    setPending(null);
    setStored(null);
    try {
      const res = await client.call('roles.assign', check.input);
      if (res.kind === 'pending_approval') setPending(res.approval);
      else {
        setStored({ warning: res.data.warning });
        void load();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send the change.');
    } finally {
      setBusy(false);
    }
  };

  const update = (change: Partial<Draft>) => {
    setPending(null);
    setStored(null);
    setDraft((old) => (old ? { ...old, ...change } : old));
  };

  const toggle = (assistant: string, on: boolean) => {
    if (!draft) return;
    const ticked = on ? [...draft.ticked, assistant] : draft.ticked.filter((a) => a !== assistant);
    const defaultAssistant = ticked.includes(draft.defaultAssistant) ? draft.defaultAssistant : (ticked[0] ?? '');
    const weights =
      on && draft.weights[assistant] === undefined ? { ...draft.weights, [assistant]: '1' } : draft.weights;
    update({ ticked, defaultAssistant, weights });
  };

  const assistants = loaded?.assistants ?? [];
  const assistantName = (one: string) => {
    const idx = assistants.findIndex((a) => a.slug === one);
    return (idx < 0 ? undefined : untrustedAt(loaded?.untrusted ?? {}, `assistants[${idx}].name`)?.text) || one;
  };

  return (
    <section className="stack">
      <div className="row spread">
        <h1>Assistants</h1>
        <Button variant="quiet" disabled={busy} onClick={() => void load()}>
          Refresh
        </Button>
      </div>
      <ThreeWords />
      <p className="muted small">
        Which assistants answer here. Knowledge, rules and permissions stay the role's, whichever assistant answers. A
        change takes effect once you approve it.
      </p>

      {error ? <StatusLine tone="warn">{error}</StatusLine> : null}

      {loaded && !role ? (
        <EmptyState title="No role to show">This receptionist has no role this session may change.</EmptyState>
      ) : null}

      {role && draft ? (
        <form
          className="card stack"
          aria-label={`Assistants for ${nameOf(role.role)}`}
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <p className="small">Answers for {role.audience === 'inside' ? 'the team only' : 'people outside'}.</p>
          {role.pick === 'mix' && role.mix?.turn === 'week' ? (
            <p data-turns>
              {`Taking turns, a week each: ${Object.keys(role.mix.weights)
                .map((one) => assistantName(one))
                .join(', ')}. The turn changes every Monday.`}
            </p>
          ) : null}

          <fieldset className="stack">
            <legend>Assistants</legend>
            {assistants.map((assistant, idx) => {
              const name = untrustedAt(loaded?.untrusted ?? {}, `assistants[${idx}].name`);
              const ticked = draft.ticked.includes(assistant.slug);
              return (
                <div key={assistant.slug} className="row wrap">
                  <label className="row">
                    <input
                      type="checkbox"
                      checked={ticked}
                      onChange={(event) => toggle(assistant.slug, event.target.checked)}
                    />
                    <span>{name?.text || assistant.slug}</span>
                  </label>
                  {ticked ? (
                    <label className="row small">
                      <input
                        type="radio"
                        name="default-assistant"
                        checked={draft.defaultAssistant === assistant.slug}
                        onChange={() => update({ defaultAssistant: assistant.slug })}
                      />
                      <span>The usual one</span>
                    </label>
                  ) : null}
                  <Link href={customizePath(assistant.slug)} aria-label={`Customize ${name?.text || assistant.slug}`}>
                    Customize
                  </Link>
                  {ticked && draft.pick === 'mix' ? (
                    <label className="row small">
                      <span>
                        Share for {name?.text || assistant.slug} (1 to {MAX_WEIGHT})
                      </span>
                      <input
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={MAX_WEIGHT}
                        step={1}
                        value={draft.weights[assistant.slug] ?? ''}
                        onChange={(event) =>
                          update({ weights: { ...draft.weights, [assistant.slug]: event.target.value } })
                        }
                      />
                    </label>
                  ) : null}
                </div>
              );
            })}
          </fieldset>

          <fieldset className="stack">
            <legend>Who answers</legend>
            <label className="row">
              <input type="radio" name="pick" checked={draft.pick === 'one'} onChange={() => update({ pick: 'one' })} />
              <span>One: the usual assistant answers every time</span>
            </label>
            <label className="row">
              <input type="radio" name="pick" checked={draft.pick === 'mix'} onChange={() => update({ pick: 'mix' })} />
              <span>Several: share the calls among the ticked assistants</span>
            </label>
            <label className="row">
              <input
                type="radio"
                name="pick"
                checked={draft.pick === 'week'}
                onChange={() => update({ pick: 'week' })}
              />
              <span>Take turns: each ticked assistant answers for a week, changing every Monday</span>
            </label>
            {draft.pick === 'mix' ? (
              <label className="row">
                <input
                  type="checkbox"
                  checked={draft.keepPerContact}
                  onChange={(event) => update({ keepPerContact: event.target.checked })}
                />
                <span>Same assistant for a returning caller</span>
              </label>
            ) : null}
          </fieldset>

          {check && 'problem' in check ? <StatusLine tone="info">{check.problem}</StatusLine> : null}
          {crossings.length > 0 ? (
            <StatusLine tone="warn">Warning: {wallWarning(nameOf(role.role), crossings)}</StatusLine>
          ) : null}

          <div className="row">
            <Button type="submit" disabled={busy || !check || 'problem' in check}>
              Send for approval
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => update(draftOf(role))}>
              Reset
            </Button>
          </div>

          {pending ? (
            <StatusLine tone="info">Waiting for your approval below. Nothing has changed yet.</StatusLine>
          ) : null}
          {stored ? <StatusLine tone="ok">Stored. {stored.warning ?? ''}</StatusLine> : null}
        </form>
      ) : null}
      {pending ? (
        <ApproveHere
          key={pending.id}
          id={pending.id}
          onApproved={() => {
            setPending(null);
            void load();
          }}
          onRefused={() => setPending(null)}
        />
      ) : null}
      <ThinksWith key={slug} slug={slug} />
    </section>
  );
}
