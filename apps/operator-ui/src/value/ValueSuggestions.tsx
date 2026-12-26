// "Who takes it" (s21-suggest-confirm, PANT-3404, D117): the selected receptionist's value suggestions that
// wait for the operator, on the Approvals screen. Each shows the rating with its reasons and the proposed
// outcome, role and assistant, with Confirm, Change (another outcome, or another allowed pair on an outside
// role) and Drop. These are confirmed operations, not approvals: each asks once, with the server's own text.
// A push for a suggestion (kind `approval`, its id only) opens `/approvals/<id>`, which marks that card.
// The item's id and the rating's outside text are shown only through `UntrustedText`, never as HTML.
import { useCallback, useEffect, useId, useState } from 'react';
import { useParams } from 'wouter';
import { OperationError } from '../api/client';
import {
  type RolePairing,
  type Untrusted,
  untrustedAt,
  type ValueBand,
  type ValueOutcome,
  type ValuePair,
  type ValueSuggestionRow,
} from '../api/operations';
import { useNameOf } from '../app/receptionists';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine, type Tone } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { refusal } from '../meetings/text';
import { useAsk } from '../meetings/useAsk';
import { ValueReasons } from './ValueReasons';

export const OUTCOME_TEXT: Record<ValueOutcome, string> = {
  operator: 'You take it',
  together: 'You take it (sitting in with the assistant is not built yet)',
  assistant: 'The assistant takes it',
  decline_hold: 'Held for a decline',
};

export function pairText(pair: ValuePair | null, nameOf: (slug: string) => string = (slug) => slug): string {
  return pair === null ? '' : ` · ${nameOf(pair.role)}, assistant ${pair.assistant}`;
}

interface Loaded {
  suggestions: ValueSuggestionRow[];
  untrusted: Untrusted;
}

export function ValueSuggestions({ slug }: { slug: string }) {
  const { client } = useServices();
  const { id: linked } = useParams<{ id?: string }>();
  const { ask, sheet } = useAsk();
  const nameOf = useNameOf();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [roles, setRoles] = useState<RolePairing[]>([]);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ tone: Tone; text: string } | null>(null);
  const [changing, setChanging] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await client.call('value.suggestions.list', { slug });
      if (result.kind === 'done') setLoaded({ suggestions: result.data.suggestions, untrusted: result.untrusted });
    } catch {
      // Suggestions are extra: keep quiet when the operation is unavailable on this listener.
      setLoaded(null);
    }
  }, [client, slug]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    void (async () => {
      try {
        const result = await client.call('roles.show', {});
        if (result.kind === 'done') setRoles(result.data.roles.filter((r) => r.audience === 'outside'));
      } catch {
        // Without the roles, Change offers the outcomes only.
      }
    })();
  }, [client]);

  const shown = loaded?.suggestions.some((s) => s.id === linked) ?? false;
  useEffect(() => {
    if (shown && linked) document.getElementById(`suggestion-${linked}`)?.scrollIntoView?.();
  }, [shown, linked]);

  if (loaded === null || (loaded.suggestions.length === 0 && !said)) return null;

  const run = async (work: () => Promise<string>) => {
    if (busy) return;
    setBusy(true);
    setSaid(null);
    try {
      setSaid({ tone: 'ok', text: await work() });
      setChanging(null);
    } catch (error) {
      if (!(error instanceof OperationError && error.code === 'confirm_declined')) {
        setSaid({ tone: 'warn', text: refusal(error) });
      }
    } finally {
      setBusy(false);
      await load();
    }
  };

  const confirm = (s: ValueSuggestionRow) =>
    void run(async () => {
      const c = ask({ title: 'Assign what is suggested?', detail: OUTCOME_TEXT[s.proposed], action: 'Confirm' });
      await client.call('value.suggestion.confirm', { slug, id: s.id }, { confirm: c });
      return 'Confirmed: it is assigned.';
    });

  const drop = (s: ValueSuggestionRow) =>
    void run(async () => {
      const c = ask({
        title: 'Drop this suggestion?',
        detail: 'Nothing is assigned from it; the booking keeps the path it had.',
        action: 'Drop',
      });
      await client.call('value.suggestion.drop', { slug, id: s.id }, { confirm: c });
      return 'Dropped. Nothing was assigned from it.';
    });

  const change = (s: ValueSuggestionRow, outcome: ValueBand, pair: { role?: string; assistant?: string }) =>
    void run(async () => {
      const c = ask({ title: 'Assign this instead?', detail: OUTCOME_TEXT[outcome], action: 'Assign' });
      await client.call('value.suggestion.change', { slug, id: s.id, outcome, ...pair }, { confirm: c });
      return 'Changed: your choice is assigned.';
    });

  return (
    <section aria-labelledby="suggestions-heading" className="inbox-section card" data-testid="value-suggestions">
      <h2 id="suggestions-heading">
        Who takes it <span className="small muted">({loaded.suggestions.length})</span>
      </h2>
      <p className="small muted">
        Your value policy suggests who takes these. Nothing changes until you confirm, change or drop each one; one you
        leave runs as it would without a value policy.
      </p>
      {said ? <StatusLine tone={said.tone}>{said.text}</StatusLine> : null}
      <ul className="inbox-cards" aria-label="Suggestions">
        {loaded.suggestions.map((s, index) => {
          const at = `suggestions[${index}]`;
          const itemId = untrustedAt(loaded.untrusted, `${at}.item_id`);
          return (
            <li
              key={s.id}
              id={`suggestion-${s.id}`}
              className="meeting"
              data-suggestion={s.id}
              data-proposed={s.proposed}
              aria-current={s.id === linked ? 'true' : undefined}
            >
              <p className="meeting-h">
                {OUTCOME_TEXT[s.proposed]}
                <span className="small muted">{pairText(s.proposed_to, nameOf)}</span>
              </p>
              <p className="small">
                {s.item === 'booking' ? 'Booking' : 'Thread'}{' '}
                {itemId ? (
                  <UntrustedText inline label="Id" source="party" text={itemId.text} truncated={itemId.truncated} />
                ) : null}{' '}
                · value {s.score}/100{s.waits ? ' · waits for you' : ''}
              </p>
              {s.rating ? (
                <ValueReasons rated={{ rating: s.rating, at: `${at}.rating` }} untrusted={loaded.untrusted} />
              ) : null}
              <div className="meeting-actions">
                <Button variant="primary" aria-disabled={busy} onClick={() => confirm(s)}>
                  Confirm
                </Button>
                <Button
                  variant="secondary"
                  aria-disabled={busy}
                  onClick={() => setChanging(changing === s.id ? null : s.id)}
                >
                  Change
                </Button>
                <Button variant="secondary" aria-disabled={busy} onClick={() => drop(s)}>
                  Drop
                </Button>
              </div>
              {changing === s.id ? (
                <ChangeForm suggestion={s} roles={roles} busy={busy} onAssign={(o, p) => change(s, o, p)} />
              ) : null}
            </li>
          );
        })}
      </ul>
      {sheet}
    </section>
  );
}

function ChangeForm({
  suggestion,
  roles,
  busy,
  onAssign,
}: {
  suggestion: ValueSuggestionRow;
  roles: RolePairing[];
  busy: boolean;
  onAssign: (outcome: ValueBand, pair: { role?: string; assistant?: string }) => void;
}) {
  const field = useId();
  const nameOf = useNameOf();
  const initial: ValueBand = suggestion.proposed === 'operator' ? 'assistant' : 'operator';
  const [outcome, setOutcome] = useState<ValueBand>(initial);
  const [role, setRole] = useState(suggestion.proposed_to?.role ?? '');
  const [assistant, setAssistant] = useState('');
  const pairing = roles.find((r) => r.role === role);
  const pair = outcome === 'operator' || role === '' ? {} : { role, ...(assistant === '' ? {} : { assistant }) };
  return (
    <form
      className="small"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) onAssign(outcome, pair);
      }}
    >
      <label htmlFor={`${field}-o`}>Who takes it </label>
      <select
        id={`${field}-o`}
        className="field"
        value={outcome}
        onChange={(e) => setOutcome(e.target.value as ValueBand)}
      >
        <option value="operator">{OUTCOME_TEXT.operator}</option>
        <option value="together">{OUTCOME_TEXT.together}</option>
        <option value="assistant">{OUTCOME_TEXT.assistant}</option>
      </select>
      {outcome !== 'operator' && roles.length > 0 ? (
        <>
          {' '}
          <label htmlFor={`${field}-r`}>Role </label>
          <select
            id={`${field}-r`}
            className="field"
            value={role}
            onChange={(e) => {
              setRole(e.target.value);
              setAssistant('');
            }}
          >
            <option value="">This receptionist</option>
            {roles.map((r) => (
              <option key={r.role} value={r.role}>
                {nameOf(r.role)}
              </option>
            ))}
          </select>
          {pairing ? (
            <>
              {' '}
              <label htmlFor={`${field}-a`}>Assistant </label>
              <select
                id={`${field}-a`}
                className="field"
                value={assistant}
                onChange={(e) => setAssistant(e.target.value)}
              >
                <option value="">Its default ({pairing.default_assistant})</option>
                {pairing.allowed.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </>
          ) : null}
        </>
      ) : null}{' '}
      <Button type="submit" variant="primary" aria-disabled={busy}>
        Assign this
      </Button>
    </form>
  );
}
