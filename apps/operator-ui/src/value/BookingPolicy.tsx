// "Who takes a booking" on the Settings screen (PANT-3506, D117, D110), in plain words. The install's value policy:
// from which number you take a booking yourself (70 shipped; everything below goes to the assistant), an optional
// band where you take it together with the assistant (off by default, 45 offered; sitting in is not built yet), the
// points per fact and per kind, the role and assistant per outcome and the calendar limits. Saving shows what would
// change and only asks (`value.policy.propose`); a signed-in person approves it right here, and a revision that moved
// on in the meantime changes nothing and says so. Then, per request kind of this receptionist, how far Cardea assigns
// on its own (`value.autonomy.set`): raising a level waits for Approve here, lowering it takes effect after its
// confirmation. A raise the record supports is offered; Cardea never raises a level itself.
import { useCallback, useEffect, useId, useState } from 'react';
import { type Confirm, OperationError, type PendingApproval } from '../api/client';
import type {
  AutonomyKind,
  AutonomyLevel,
  Operations,
  PolicyPair,
  RolePairing,
  ValuePolicy,
  Weekday,
} from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useNameOf } from '../app/receptionists';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';
import { WAITING } from '../wizard/Review';

type PolicyView = Operations['value.policy.get']['output'];
type AutonomyView = Operations['value.autonomy.show']['output'];

/** The number offered when the together band is switched on (D117). */
export const TOGETHER_OFFERED = 45;
const POINTS_LIMIT = 50;
const WEEKDAYS: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_TEXT: Record<Weekday, string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
};

export const NEVER_DECLINES =
  'A low number never declines anybody: it only decides who takes the booking. Only the scam check holds one back.';

export const KIND_TEXT: Record<AutonomyKind, string> = {
  '*': 'Every kind',
  buy: 'Wants to buy from you',
  hire: 'Wants to hire you',
  partner: 'Wants to work together as partners',
  advice: 'Asks for advice',
  pitch_to_us: 'Wants to sell you something',
  other: 'Something else',
  unknown: 'Not clear what they want',
};

export const LEVEL_TEXT: Record<AutonomyLevel, string> = {
  suggest: 'Ask me every time',
  assistant_calls: 'The assistant takes its own calls',
  assign_and_tell: 'Assign it and tell me',
};
const LEVEL_ORDER: readonly AutonomyLevel[] = ['suggest', 'assistant_calls', 'assign_and_tell'];

const failed = (error: unknown, fallback: string) => (error instanceof OperationError ? error.message : fallback);

interface PairDraft {
  role: string;
  assistant: string;
}
interface BlockDraft {
  days: Weekday[];
  from: string;
  to: string;
}
interface Draft {
  operator: string;
  together: boolean;
  togetherFrom: string;
  facts: Record<string, string>;
  kinds: Record<string, string>;
  pairs: { together: PairDraft; assistant: PairDraft };
  zone: string;
  perDay: string;
  perWeek: string;
  blocks: BlockDraft[];
}

const pairDraft = (pair: PolicyPair | undefined): PairDraft => ({
  role: pair?.role ?? '',
  assistant: pair?.assistant ?? '',
});

export function draftOf(view: PolicyView): Draft {
  const { policy, points } = view;
  const from = (outcome: string) => policy.bands.find((b) => b.outcome === outcome)?.from;
  const together = from('together');
  return {
    operator: String(from('operator') ?? 70),
    together: together !== undefined,
    togetherFrom: String(together ?? TOGETHER_OFFERED),
    facts: Object.fromEntries(points.facts.map((f) => [f.fact, String(f.points)])),
    kinds: Object.fromEntries(points.kinds.map((k) => [k.kind, String(k.points)])),
    pairs: { together: pairDraft(policy.assign.together), assistant: pairDraft(policy.assign.assistant) },
    zone: policy.limits.zone,
    perDay: policy.limits.per_day === null ? '' : String(policy.limits.per_day),
    perWeek: policy.limits.per_week === null ? '' : String(policy.limits.per_week),
    blocks: policy.limits.blocks.map((b) => ({ days: [...b.days], from: b.from, to: b.to })),
  };
}

const whole = (text: string) => (/^-?\d+$/.test(text.trim()) ? Number(text.trim()) : Number.NaN);

/** The policy the draft stands for, or the one thing to fix first, in plain words. */
export function policyOf(draft: Draft, view: PolicyView): { policy: ValuePolicy } | { problem: string } {
  const operator = whole(draft.operator);
  if (!(operator >= 1 && operator <= 100)) return { problem: 'You take it from a whole number between 1 and 100.' };
  const bands: ValuePolicy['bands'] = [{ from: operator, outcome: 'operator' }];
  if (draft.together) {
    const together = whole(draft.togetherFrom);
    if (!(together >= 1 && together < operator)) {
      return { problem: `Together starts at a whole number from 1 to ${operator - 1}, below where you take it.` };
    }
    bands.push({ from: together, outcome: 'together' });
  }
  bands.push({ from: 0, outcome: 'assistant' });

  const weights: ValuePolicy['weights'] = {};
  for (const f of view.points.facts) {
    const points = whole(draft.facts[f.fact] ?? '');
    if (!(Math.abs(points) <= POINTS_LIMIT)) return { problem: `Points are whole numbers from -50 to 50: ${f.note}` };
    if (points !== f.shipped) weights[f.fact] = points;
  }
  const kindWeights: ValuePolicy['kind_weights'] = {};
  for (const k of view.points.kinds) {
    const points = whole(draft.kinds[k.kind] ?? '');
    if (!(Math.abs(points) <= POINTS_LIMIT)) {
      return { problem: `Points are whole numbers from -50 to 50: ${KIND_TEXT[k.kind]}.` };
    }
    if (points !== k.shipped) kindWeights[k.kind] = points;
  }

  const limit = (text: string, most: number, what: string): number | null | string => {
    if (text.trim() === '') return null;
    const n = whole(text);
    return n >= 0 && n <= most ? n : `${what} is a whole number from 0 to ${most}, or empty for no limit.`;
  };
  const perDay = limit(draft.perDay, 100, 'At most a day');
  if (typeof perDay === 'string') return { problem: perDay };
  const perWeek = limit(draft.perWeek, 500, 'At most a week');
  if (typeof perWeek === 'string') return { problem: perWeek };
  for (const b of draft.blocks) {
    if (b.days.length === 0) return { problem: 'Each time you take no calls needs at least one day.' };
    if (!(b.from < b.to)) return { problem: 'Each time you take no calls ends after it starts, on the same day.' };
  }
  if (draft.zone.trim() === '') return { problem: 'Name your time zone, for example Europe/Berlin.' };

  const pair = (p: PairDraft): PolicyPair | undefined =>
    p.role === '' ? undefined : { role: p.role, ...(p.assistant === '' ? {} : { assistant: p.assistant }) };
  const together = pair(draft.pairs.together);
  const assistant = pair(draft.pairs.assistant);
  return {
    policy: {
      bands,
      rules: view.policy.rules,
      assign: { ...(together ? { together } : {}), ...(assistant ? { assistant } : {}) },
      limits: {
        zone: draft.zone.trim(),
        per_day: perDay,
        per_week: perWeek,
        blocks: draft.blocks.map((b) => ({ days: WEEKDAYS.filter((d) => b.days.includes(d)), from: b.from, to: b.to })),
      },
      weights,
      kind_weights: kindWeights,
      confirm: view.policy.confirm,
    },
  };
}

type NameOf = (slug: string) => string;
const pairText = (p: PolicyPair | undefined, nameOf: NameOf) =>
  p === undefined ? "the booking's own receptionist" : `${nameOf(p.role)}, ${p.assistant ?? 'its default assistant'}`;
const noLimit = (n: number | null) => (n === null ? 'no limit' : String(n));
const blockText = (b: ValuePolicy['limits']['blocks'][number]) =>
  `${b.days.map((d) => DAY_TEXT[d]).join(', ')} ${b.from}-${b.to}`;

/** What saving `next` would change against the policy in force, one plain line each. */
export function changesOf(view: PolicyView, next: ValuePolicy, nameOf: NameOf = (slug) => slug): string[] {
  const now = view.policy;
  const lines: string[] = [];
  const from = (p: ValuePolicy, outcome: string) => p.bands.find((b) => b.outcome === outcome)?.from;
  const bandsOf = (p: ValuePolicy) =>
    JSON.stringify([...p.bands].sort((a, b) => b.from - a.from).map((b) => [b.from, b.outcome]));
  if (bandsOf(now) !== bandsOf(next)) {
    const op = (p: ValuePolicy) => from(p, 'operator');
    const tg = (p: ValuePolicy) => from(p, 'together');
    if (op(now) !== op(next)) lines.push(`You take it from ${op(next)} (now ${op(now) ?? 'never'}).`);
    if (tg(now) !== tg(next)) {
      lines.push(
        tg(next) === undefined
          ? `No together band (now from ${tg(now)}).`
          : `Together from ${tg(next)} (now ${tg(now) === undefined ? 'off' : `from ${tg(now)}`}).`,
      );
    }
    if (lines.length === 0) lines.push('The bands are rebuilt as: you, then the assistant from 0.');
  }
  for (const f of view.points.facts) {
    const points = next.weights[f.fact] ?? f.shipped;
    if (points !== f.points) lines.push(`${f.note} ${points} points (now ${f.points}).`);
  }
  for (const k of view.points.kinds) {
    const points = next.kind_weights[k.kind] ?? k.shipped;
    if (points !== k.points) lines.push(`${KIND_TEXT[k.kind]}: ${points} points (now ${k.points}).`);
  }
  for (const outcome of ['together', 'assistant'] as const) {
    if (JSON.stringify(now.assign[outcome] ?? null) !== JSON.stringify(next.assign[outcome] ?? null)) {
      lines.push(
        `${outcome === 'together' ? 'Together' : 'Assistant'} calls go to ${pairText(next.assign[outcome], nameOf)} (now ${pairText(now.assign[outcome], nameOf)}).`,
      );
    }
  }
  if (now.limits.zone !== next.limits.zone) lines.push(`Time zone ${next.limits.zone} (now ${now.limits.zone}).`);
  if (now.limits.per_day !== next.limits.per_day) {
    lines.push(`At most a day: ${noLimit(next.limits.per_day)} (now ${noLimit(now.limits.per_day)}).`);
  }
  if (now.limits.per_week !== next.limits.per_week) {
    lines.push(`At most a week: ${noLimit(next.limits.per_week)} (now ${noLimit(now.limits.per_week)}).`);
  }
  if (JSON.stringify(now.limits.blocks) !== JSON.stringify(next.limits.blocks)) {
    const list = (bs: ValuePolicy['limits']['blocks']) => (bs.length === 0 ? 'none' : bs.map(blockText).join('; '));
    lines.push(`Times you take no calls: ${list(next.limits.blocks)} (now ${list(now.limits.blocks)}).`);
  }
  return lines;
}

export function WhoTakesABooking({ slug }: { slug: string }) {
  return (
    <section className="card settings-group booking-policy" aria-label="Who takes a booking" data-card="booking-policy">
      <h2>Who takes a booking</h2>
      <p className="small muted">
        Cardea gives every booking request a number from 0 to 100 and sends it to you or to an assistant by that number.{' '}
        {NEVER_DECLINES}
      </p>
      <PolicyPart />
      <AutonomyPart slug={slug} />
    </section>
  );
}

function PolicyPart() {
  const { client } = useServices();
  const nameOf = useNameOf();
  const [view, setView] = useState<PolicyView | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const [roles, setRoles] = useState<RolePairing[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [waiting, setWaiting] = useState<PendingApproval | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();

  const reload = useCallback(async () => {
    try {
      const result = await client.call('value.policy.get', {});
      if (result.kind === 'done') {
        setView(result.data);
        setDraft(draftOf(result.data));
      }
      setUnreadable(false);
    } catch {
      setUnreadable(true);
    }
  }, [client]);

  useEffect(() => {
    void reload();
    void client.call('roles.show', {}).then(
      (result) => result.kind === 'done' && setRoles(result.data.roles.filter((r) => r.audience === 'outside')),
      () => undefined,
    );
  }, [client, reload]);

  if (unreadable) return <StatusLine tone="bad">Could not read who takes a booking.</StatusLine>;
  if (view === null || draft === null) return <p className="small muted">Reading who takes a booking...</p>;

  const built = policyOf(draft, view);
  const changes = 'policy' in built ? changesOf(view, built.policy, nameOf) : [];
  const edit = (change: Partial<Draft>) => {
    setDraft({ ...draft, ...change });
    setNotice(null);
  };

  const save = async () => {
    if (!('policy' in built)) return;
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      const result = await client.call('value.policy.propose', { base_revision: view.revision, policy: built.policy });
      if (result.kind === 'pending_approval') setWaiting(result.approval);
      else if (result.data.pending_approval !== null) setWaiting(result.data.pending_approval);
    } catch (error) {
      setProblem(failed(error, 'Not saved; nothing changed. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  const decided = async (approved: boolean) => {
    setWaiting(null);
    await reload();
    setNotice(approved ? 'Approved: the new policy is in force.' : 'Turned down: nothing changed.');
  };

  const others = view.pending.filter((p) => p.id !== waiting?.id);

  return (
    <div className="booking-policy-part" data-revision={view.revision}>
      <p className="small muted">
        For every receptionist of this install. A change takes effect only after a signed-in person approves it.
      </p>
      <ul className="settings">
        <li className="setting">
          <label className="lbl" htmlFor={`${id}-op`}>
            You take it from
          </label>
          <div className="setting-edit">
            <input
              id={`${id}-op`}
              className="field number"
              type="number"
              inputMode="numeric"
              min={1}
              max={100}
              value={draft.operator}
              aria-describedby={`${id}-op-h`}
              onChange={(e) => edit({ operator: e.target.value })}
            />
          </div>
          <p id={`${id}-op-h`} className="small muted">
            From this number up, the booking is yours. Everything below goes to the assistant.
          </p>
        </li>
        <li className="setting">
          <label className="choice">
            <input
              type="checkbox"
              checked={draft.together}
              onChange={(e) => edit({ together: e.target.checked, togetherFrom: String(TOGETHER_OFFERED) })}
            />
            <span>
              <strong>You take it together with the assistant</strong>
              <span className="small muted"> Off by default. Sitting in with the assistant is not built yet.</span>
            </span>
          </label>
          {draft.together ? (
            <div className="setting-edit">
              <label className="lbl" htmlFor={`${id}-tg`}>
                Together from
              </label>
              <input
                id={`${id}-tg`}
                className="field number"
                type="number"
                inputMode="numeric"
                min={1}
                max={99}
                value={draft.togetherFrom}
                onChange={(e) => edit({ togetherFrom: e.target.value })}
              />
            </div>
          ) : null}
        </li>
        <li className="setting">
          <span className="setting-name">Who answers for you</span>
          {draft.together ? (
            <PairPicker
              label="Together calls"
              roles={roles}
              pair={draft.pairs.together}
              onChange={(together) => edit({ pairs: { ...draft.pairs, together } })}
            />
          ) : null}
          <PairPicker
            label="Assistant calls"
            roles={roles}
            pair={draft.pairs.assistant}
            onChange={(assistant) => edit({ pairs: { ...draft.pairs, assistant } })}
          />
        </li>
        <li className="setting">
          <details>
            <summary>Points per fact and per kind</summary>
            <p className="small muted">Each fact found adds or takes away these points, from -50 to 50.</p>
            <PointsList
              rows={view.points.facts.map((f) => ({ key: f.fact, label: f.note, shipped: f.shipped }))}
              values={draft.facts}
              onChange={(facts) => edit({ facts })}
            />
            <PointsList
              rows={view.points.kinds.map((k) => ({ key: k.kind, label: KIND_TEXT[k.kind], shipped: k.shipped }))}
              values={draft.kinds}
              onChange={(kinds) => edit({ kinds })}
            />
          </details>
        </li>
        <li className="setting">
          <details>
            <summary>Calendar limits</summary>
            <Limits draft={draft} edit={edit} />
          </details>
        </li>
      </ul>
      {view.policy.rules.length > 0 ? (
        <p className="small muted">
          {view.policy.rules.length} rule{view.policy.rules.length === 1 ? '' : 's'} per kind, set at the terminal, stay
          as they are.
        </p>
      ) : null}
      {'problem' in built ? <StatusLine tone="warn">{built.problem}</StatusLine> : null}
      {changes.length > 0 ? (
        <div className="what-changes" data-changes={changes.length}>
          <h3>What would change</h3>
          <ul>
            {changes.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {changes.length > 0 ? (
        <div className="actions">
          <Button disabled={busy || waiting !== null} onClick={() => void save()}>
            Ask for approval
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => edit(draftOf(view))}>
            Undo my changes
          </Button>
        </div>
      ) : null}
      {notice ? <StatusLine tone="ok">{notice}</StatusLine> : null}
      {problem ? (
        <div className="actions">
          <StatusLine tone="bad">{problem}</StatusLine>
          <Button variant="secondary" onClick={() => void reload().then(() => setProblem(null))}>
            Read it again
          </Button>
        </div>
      ) : null}
      {waiting ? (
        <div className="pending-approval" data-approval={waiting.id}>
          <StatusLine tone="warn">{WAITING}. Nothing changed yet.</StatusLine>
          <ApproveHere
            key={waiting.id}
            id={waiting.id}
            label="the booking policy"
            onApproved={() => void decided(true)}
            onRefused={() => void decided(false)}
          />
        </div>
      ) : null}
      {others.length > 0 ? (
        <div className="pending-approval" data-waiting={others.length}>
          <p className="small">Also waiting for a person:</p>
          {others.map((p) => (
            <ApproveHere
              key={p.id}
              id={p.id}
              label="that policy change"
              onApproved={() => void decided(true)}
              onRefused={() => void decided(false)}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function PairPicker({
  label,
  roles,
  pair,
  onChange,
}: {
  label: string;
  roles: readonly RolePairing[];
  pair: PairDraft;
  onChange(pair: PairDraft): void;
}) {
  const id = useId();
  const nameOf = useNameOf();
  const known = roles.some((r) => r.role === pair.role);
  const role = roles.find((r) => r.role === pair.role);
  const allowed = role?.allowed ?? (pair.assistant === '' ? [] : [pair.assistant]);
  return (
    <div className="setting-edit">
      <label className="lbl" htmlFor={`${id}-r`}>
        {label}: role
      </label>
      <select
        id={`${id}-r`}
        className="field"
        value={pair.role}
        onChange={(e) => onChange({ role: e.target.value, assistant: '' })}
      >
        <option value="">The booking's own receptionist</option>
        {pair.role !== '' && !known ? <option value={pair.role}>{nameOf(pair.role)}</option> : null}
        {roles.map((r) => (
          <option key={r.role} value={r.role}>
            {nameOf(r.role)}
          </option>
        ))}
      </select>
      {pair.role !== '' ? (
        <>
          <label className="lbl" htmlFor={`${id}-a`}>
            {label}: assistant
          </label>
          <select
            id={`${id}-a`}
            className="field"
            value={pair.assistant}
            onChange={(e) => onChange({ ...pair, assistant: e.target.value })}
          >
            <option value="">{role ? `Its default (${role.default_assistant})` : 'Its default'}</option>
            {allowed.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </>
      ) : null}
    </div>
  );
}

function PointsList({
  rows,
  values,
  onChange,
}: {
  rows: { key: string; label: string; shipped: number }[];
  values: Record<string, string>;
  onChange(values: Record<string, string>): void;
}) {
  const id = useId();
  return (
    <ul className="settings points">
      {rows.map((row, i) => (
        <li key={row.key} className="setting-edit">
          <label className="lbl" htmlFor={`${id}-${i}`}>
            {row.label}
          </label>
          <input
            id={`${id}-${i}`}
            className="field number"
            type="number"
            inputMode="numeric"
            min={-POINTS_LIMIT}
            max={POINTS_LIMIT}
            value={values[row.key] ?? ''}
            aria-describedby={`${id}-${i}-s`}
            onChange={(e) => onChange({ ...values, [row.key]: e.target.value })}
          />
          <span id={`${id}-${i}-s`} className="small muted">
            shipped {row.shipped}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Limits({ draft, edit }: { draft: Draft; edit(change: Partial<Draft>): void }) {
  const id = useId();
  const setBlock = (index: number, change: Partial<BlockDraft>) =>
    edit({ blocks: draft.blocks.map((b, i) => (i === index ? { ...b, ...change } : b)) });
  return (
    <div className="limits">
      <p className="small muted">How many bookings you and together take, and when you take none.</p>
      <div className="setting-edit">
        <label className="lbl" htmlFor={`${id}-zone`}>
          Your time zone
        </label>
        <input
          id={`${id}-zone`}
          className="field"
          value={draft.zone}
          autoComplete="off"
          onChange={(e) => edit({ zone: e.target.value })}
        />
      </div>
      <div className="setting-edit">
        <label className="lbl" htmlFor={`${id}-day`}>
          At most a day
        </label>
        <input
          id={`${id}-day`}
          className="field number"
          type="number"
          inputMode="numeric"
          min={0}
          max={100}
          placeholder="no limit"
          value={draft.perDay}
          onChange={(e) => edit({ perDay: e.target.value })}
        />
        <label className="lbl" htmlFor={`${id}-week`}>
          At most a week
        </label>
        <input
          id={`${id}-week`}
          className="field number"
          type="number"
          inputMode="numeric"
          min={0}
          max={500}
          placeholder="no limit"
          value={draft.perWeek}
          onChange={(e) => edit({ perWeek: e.target.value })}
        />
      </div>
      {draft.blocks.map((b, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a block has no id of its own; it is edited in place
        <fieldset key={index} className="block">
          <legend>Time you take no calls {index + 1}</legend>
          <div className="days">
            {WEEKDAYS.map((d) => (
              <label key={d} className="day">
                <input
                  type="checkbox"
                  checked={b.days.includes(d)}
                  onChange={(e) =>
                    setBlock(index, { days: e.target.checked ? [...b.days, d] : b.days.filter((x) => x !== d) })
                  }
                />
                {DAY_TEXT[d]}
              </label>
            ))}
          </div>
          <div className="setting-edit">
            <label className="lbl" htmlFor={`${id}-${index}-f`}>
              From
            </label>
            <input
              id={`${id}-${index}-f`}
              className="field"
              type="time"
              value={b.from}
              onChange={(e) => setBlock(index, { from: e.target.value })}
            />
            <label className="lbl" htmlFor={`${id}-${index}-t`}>
              To
            </label>
            <input
              id={`${id}-${index}-t`}
              className="field"
              type="time"
              value={b.to}
              onChange={(e) => setBlock(index, { to: e.target.value })}
            />
            <Button variant="secondary" onClick={() => edit({ blocks: draft.blocks.filter((_, i) => i !== index) })}>
              Remove
            </Button>
          </div>
        </fieldset>
      ))}
      <Button
        variant="secondary"
        onClick={() =>
          edit({ blocks: [...draft.blocks, { days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '12:00', to: '13:00' }] })
        }
      >
        Add a time you take no calls
      </Button>
    </div>
  );
}

type AutonomyWaiting = { kind: AutonomyKind; approval: PendingApproval };

function AutonomyPart({ slug }: { slug: string }) {
  const { client } = useServices();
  const [view, setView] = useState<AutonomyView | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const [chosen, setChosen] = useState<Partial<Record<AutonomyKind, AutonomyLevel>>>({});
  const [waiting, setWaiting] = useState<AutonomyWaiting | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const id = useId();

  const reload = useCallback(async () => {
    try {
      const result = await client.call('value.autonomy.show', { slug });
      if (result.kind === 'done') setView(result.data);
      setUnreadable(false);
    } catch {
      setUnreadable(true);
    }
  }, [client, slug]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const set = async (kind: AutonomyKind, level: AutonomyLevel, confirm: Confirm) => {
    setProblem(null);
    setNotice(null);
    try {
      const result = await client.call('value.autonomy.set', { slug, kind, level }, { confirm });
      if (result.kind === 'pending_approval') {
        setWaiting({ kind, approval: result.approval });
        return;
      }
      setChosen((c) => ({ ...c, [kind]: undefined }));
      setNotice(`${KIND_TEXT[kind]}: ${LEVEL_TEXT[level]}.`);
      await reload();
    } catch (error) {
      setProblem(failed(error, 'Not changed; try again.'));
    }
  };

  const decided = async (approved: boolean) => {
    const was = waiting;
    setWaiting(null);
    if (was !== null) setChosen((c) => ({ ...c, [was.kind]: undefined }));
    await reload();
    setNotice(approved ? 'Approved: the new level is in force.' : 'Turned down: nothing changed.');
  };

  const what = (level: AutonomyLevel) => view?.levels.find((l) => l.level === level)?.what ?? '';

  return (
    <div className="autonomy" data-slug={slug}>
      <details open={(view?.raises.length ?? 0) > 0 || undefined}>
        <summary>
          <h3>How far Cardea assigns on its own</h3>
          {view === null ? null : (
            <span className="small muted">
              {' '}
              {view.kinds.every((k) => k.level === 'assistant_calls')
                ? `The default for all ${view.kinds.length} kinds of request`
                : `Set for ${view.kinds.filter((k) => k.level !== 'assistant_calls').length} of ${view.kinds.length} kinds of request`}
            </span>
          )}
        </summary>
        <p className="small muted">
          Per kind of request to this receptionist. Raising a level waits for a signed-in person to approve it here;
          lowering one takes effect once you confirm it. Cardea never raises a level itself.
        </p>
        {unreadable ? <StatusLine tone="bad">Could not read how far Cardea assigns on its own.</StatusLine> : null}
        {view === null ? null : (
          <ul className="settings autonomy-kinds">
            {view.kinds.map((k) => {
              const level = chosen[k.kind] ?? k.level;
              const select = `${id}-${k.kind}`;
              return (
                <li key={k.kind} className="setting" data-kind={k.kind} data-level={k.level}>
                  <div className="setting-h">
                    <label className="setting-name" htmlFor={select}>
                      {KIND_TEXT[k.kind]}
                    </label>
                  </div>
                  <div className="setting-edit">
                    <select
                      id={select}
                      className="field"
                      value={level}
                      aria-describedby={level === k.level ? undefined : `${select}-w`}
                      onChange={(e) => setChosen({ ...chosen, [k.kind]: e.target.value as AutonomyLevel })}
                    >
                      {LEVEL_ORDER.map((l) => (
                        <option key={l} value={l}>
                          {LEVEL_TEXT[l]}
                          {l === 'assistant_calls' ? ' (default)' : ''}
                        </option>
                      ))}
                    </select>
                    {level === k.level ? null : (
                      <ConfirmButton
                        short="Change it"
                        label={`Set ${KIND_TEXT[k.kind].toLowerCase()}`}
                        variant="secondary"
                        disabled={waiting !== null}
                        run={(confirm) => set(k.kind, level, confirm)}
                      />
                    )}
                  </div>
                  {level === k.level ? null : (
                    <p id={`${select}-w`} className="small muted">
                      Now: <span data-value>{LEVEL_TEXT[k.level]}</span>. {what(level)}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </details>
      {view?.raises.map((r) => (
        <div key={r.kind} className="raise" data-raise={r.kind}>
          <p className="small">
            {KIND_TEXT[r.kind]}: {r.confirmed} confirmed with no change or drop. The record supports{' '}
            <strong>{LEVEL_TEXT[r.to]}</strong>. Nothing changes unless you raise it.
          </p>
          <ConfirmButton
            label={`Raise ${KIND_TEXT[r.kind].toLowerCase()}`}
            variant="secondary"
            disabled={waiting !== null}
            run={(confirm) => set(r.kind, r.to, confirm)}
          />
        </div>
      ))}
      {notice ? <StatusLine tone="ok">{notice}</StatusLine> : null}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {waiting ? (
        <div className="pending-approval" data-approval={waiting.approval.id}>
          <StatusLine tone="warn">{WAITING}. Nothing changed yet.</StatusLine>
          <ApproveHere
            key={waiting.approval.id}
            id={waiting.approval.id}
            label={`the level for ${KIND_TEXT[waiting.kind].toLowerCase()}`}
            onApproved={() => void decided(true)}
            onRefused={() => void decided(false)}
          />
        </div>
      ) : null}
    </div>
  );
}
