// The approvals queue (D41, D110): what waits, when it expires, and Approve or Turn it down for each. What is decided
// at a terminal only shows its command (`ApproveHere`).
//
// `/approvals/:id` marks that approval and scrolls to it: an approval push lands here (s12-push).
//
// PANT-3542: several changes the same helper asked for can be ticked and approved with one button (each is still
// applied and recorded on its own), and a request that ran out stays under "Ran out" for 30 days with one button,
// Ask again, which makes a new request that still needs approving.
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'wouter';
import { OperationError } from '../api/client';
import type { RanOutApprovalEntry } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { type ApprovalItem, useApprovals } from '../app/approvals';
import { useNameOf } from '../app/receptionists';
import { RowKeys, rowProps } from '../app/rows';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { HeldBookings } from '../inbox/HeldBookings';
import { useHeldRequests } from '../meetings/held';
import { ValueSuggestions } from '../value/ValueSuggestions';

export const TERMINAL_HINT = 'Or at a terminal on the machine that runs Cardea:';
export const APPROVAL_DETAILS = 'Details';

/** The exact command shown and copied for an approval. */
export function approveCommand(id: string): string {
  return `cardea approve ${id}`;
}

const SURFACES: Record<string, string> = {
  api: 'the operator API (this app or another API client)',
  mcp: 'an MCP client',
  cli: 'the terminal',
};

const ASKED_BY: Record<string, string> = {
  api: 'this app or another client',
  mcp: 'your AI',
  cli: 'the terminal',
};

/** What an approval is about, from its operation: two of them on one page are told apart at a glance. */
const KINDS: readonly (readonly [RegExp, string])[] = [
  [/^knowledge\./, 'What callers may hear'],
  [/^(booking|calendar|meetings)\./, 'Meetings and calendar'],
  [/^(numbers|phone|channel|public_address)\./, 'Phone'],
  [/^(value|settings\.rules)\./, 'Your rules'],
  [/^settings\.install\./, 'This install'],
  [/^settings\./, 'A setting'],
  [/^(receptionist|setup|intake|wizard)\./, 'A receptionist'],
  [/^(character|persona)\./, 'How it comes across'],
  [/^(replies|messages|gmail|linkedin|email)\./, 'A message'],
  [/^(update|backup|where|host|install)\./, 'This install'],
  [/^share\./, 'Improve for others'],
];
export function approvalKind(operation: string | null | undefined): string {
  return KINDS.find(([is]) => is.test(operation ?? ''))?.[1] ?? 'A change';
}

export function surfaceLabel(surface: string): string {
  return SURFACES[surface] ?? surface;
}

/** Time left until `expiresAt`: whole hours while there are any, then `m:ss`; never negative. */
export function countdown(expiresAt: number, now: number): string {
  const total = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const hours = Math.floor(total / 3600);
  if (hours > 0) return hours === 1 ? '1 hour' : `${hours} hours`;
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function CopyCommand({ command }: { command: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <div className="approval-command">
      <code data-testid="approve-command">{command}</code>
      <Button
        variant="secondary"
        aria-label="Copy the command"
        onClick={async () => setState((await copyText(command)) ? 'copied' : 'failed')}
      >
        Copy
      </Button>
      {state === 'copied' ? <span className="small muted">Copied</span> : null}
      {state === 'failed' ? <span className="small muted">Select the command and copy it</span> : null}
    </div>
  );
}

/** `compact`: one line on Home, with who asked under "Details"; the queue itself shows it all. */
export function ApprovalRow({
  item,
  now,
  selected,
  compact = false,
  leaving = false,
}: {
  item: ApprovalItem;
  now: number;
  selected: boolean;
  compact?: boolean;
  /** Decided, and closing up now (PANT-3618): drawn as leaving, and nothing in it takes a press. */
  leaving?: boolean;
}) {
  const left = countdown(item.expiresAt, now);
  const nameOf = useNameOf();
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (selected) row.current?.scrollIntoView?.({ block: 'center' });
  }, [selected]);
  const asked = (
    <p className="small muted">
      {item.receptionist_slug ? <>For {nameOf(item.receptionist_slug)} · </> : null}
      Asked by {ASKED_BY[item.surface] ?? item.surface} · expires in{' '}
      <time dateTime={new Date(item.expiresAt).toISOString()} data-testid="approval-countdown">
        {left}
      </time>
    </p>
  );
  return (
    <li
      ref={row}
      className={`${compact ? 'waiting-row' : 'card'} approval${selected ? ' selected' : ''}${leaving ? ' leaving' : ''}`}
      data-approval-id={item.id}
      aria-current={selected ? 'true' : undefined}
      inert={leaving || undefined}
      {...rowProps(`/approvals/${encodeURIComponent(item.id)}`)}
    >
      <RowKeys>
        <p className="approval-kind small">{approvalKind(item.operation)}</p>
        {item.untrustedSummary ? (
          <UntrustedText
            text={item.untrustedSummary.text}
            source="summary"
            truncated={item.untrustedSummary.truncated}
            label="Described change"
          />
        ) : (
          <p className="approval-summary">{item.summary}</p>
        )}
        {compact ? null : asked}
        <ApproveHere
          key={item.outdated ?? ''}
          id={item.id}
          brief
          label={(item.untrustedSummary ? null : item.summary?.replace(/\.$/, '')) || approvalKind(item.operation)}
        />
        <details>
          <summary className="small">{APPROVAL_DETAILS}</summary>
          {compact ? asked : null}
          <p className="small muted">
            Asked from: <span data-testid="approval-surface">{surfaceLabel(item.surface)}</span>
          </p>
          <p className="small muted">
            <code className="approval-id">{item.id}</code>
            {item.operation ? ` ${item.operation}` : null}
          </p>
          {item.outdated ? null : (
            <>
              <p className="small">{TERMINAL_HINT}</p>
              <CopyCommand command={approveCommand(item.id)} />
            </>
          )}
        </details>
      </RowKeys>
    </li>
  );
}

/** Who asked, in words: a helper's token, an MCP client, or this app. */
export function helperLabel(askedBy: string): string {
  if (askedBy === 'ui') return 'this app';
  if (askedBy.startsWith('token:')) return `the helper with API token ${askedBy.slice('token:'.length)}`;
  if (askedBy.startsWith('mcp:')) return `the MCP helper ${askedBy.slice('mcp:'.length)}`;
  return askedBy;
}

/** Several waiting changes from one helper, a tick box each and one Approve button. */
export function ApproveTogether({ helper, items }: { helper: string; items: readonly ApprovalItem[] }) {
  const { person } = useServices();
  const { refresh } = useApprovals();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const chosen = items.filter((item) => ticked.has(item.id)).map((item) => item.id);
  const toggle = (id: string, on: boolean) =>
    setTicked((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || chosen.length === 0) return;
    setBusy(true);
    setProblem(null);
    setDone(null);
    try {
      const answer = await person.approveAll(chosen);
      const failed = answer.results.filter((one) => !one.ok);
      setDone(
        failed.length === 0
          ? `Approved ${answer.approved}. Each is in place now.`
          : `Approved ${answer.approved}; ${failed.length} did not go through: ${failed.map((one) => one.message ?? one.id).join(' ')}`,
      );
      setTicked(new Set());
      refresh();
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card approve-together" data-helper={helper} onSubmit={submit} autoComplete="off">
      <p>
        Asked by {helperLabel(helper)} <span className="muted">({items.length})</span>
      </p>
      <ul className="small">
        {items.map((item) => (
          <li key={item.id}>
            <label>
              <input
                type="checkbox"
                checked={ticked.has(item.id)}
                disabled={busy}
                onChange={(event) => toggle(item.id, event.currentTarget.checked)}
              />{' '}
              {item.summary}
            </label>
          </li>
        ))}
      </ul>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {done ? <StatusLine tone="ok">{done}</StatusLine> : null}
      <Button type="submit" disabled={busy || chosen.length === 0}>
        {busy ? 'Working...' : `Approve ${chosen.length} ticked`}
      </Button>
    </form>
  );
}

/** Requests that ran out in the last 30 days; the server lists them with `approvals.ran_out`. */
function useRanOut() {
  const { client } = useServices();
  const [ranOut, setRanOut] = useState<readonly RanOutApprovalEntry[]>([]);
  const load = useCallback(() => {
    client.call('approvals.ran_out', {}).then(
      (result) => {
        if (result.kind === 'done' && Array.isArray(result.data?.approvals)) setRanOut(result.data.approvals);
      },
      () => {},
    );
  }, [client]);
  useEffect(load, [load]);
  return { ranOut, load };
}

export function RanOutRow({ item, onAsked }: { item: RanOutApprovalEntry; onAsked(): void }) {
  const { person } = useServices();
  const [state, setState] = useState<'open' | 'busy' | 'asked'>('open');
  const [problem, setProblem] = useState<string | null>(null);
  const ask = async () => {
    setState('busy');
    setProblem(null);
    try {
      await person.askAgain(item.id);
      setState('asked');
      onAsked();
    } catch (error) {
      setState('open');
      setProblem(error instanceof OperationError ? error.message : 'That did not work. Try again.');
    }
  };
  return (
    <li className="card approval ran-out" data-ran-out-id={item.id}>
      <p className="approval-summary">{item.summary}</p>
      <p className="small muted">
        Asked from: {surfaceLabel(item.surface)} · ran out{' '}
        <time dateTime={item.ran_out_at}>{new Date(item.ran_out_at).toLocaleString()}</time>
      </p>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {state === 'asked' ? (
        <StatusLine tone="ok">Asked again. The new request waits for approval above.</StatusLine>
      ) : (
        <Button
          variant="secondary"
          disabled={state === 'busy'}
          aria-label={`Ask again: ${item.operation}`}
          onClick={() => void ask()}
        >
          {state === 'busy' ? 'Working...' : 'Ask again'}
        </Button>
      )}
    </li>
  );
}

export function Approvals({ title = 'Approvals' }: { title?: string }) {
  const { items, rows, leaving, now, loaded, failed, refresh } = useApprovals();
  const { ranOut, load } = useRanOut();
  const byHelper = new Map<string, ApprovalItem[]>();
  for (const item of items) {
    if (!item.asked_by) continue;
    byHelper.set(item.asked_by, [...(byHelper.get(item.asked_by) ?? []), item]);
  }
  const together = [...byHelper].filter(([, group]) => group.length > 1);
  const { id } = useParams<{ id?: string }>();
  const { slug } = useSelection();
  const held = useHeldRequests(slug);
  // A held booking waits for a yes too (PANT-3419): it shows here as well as on Home and in Mail threads.
  const nothing = loaded && rows.length === 0 && held.loaded && held.held.length === 0;
  return (
    <section aria-labelledby="screen-title">
      <h1 id="screen-title">{title}</h1>
      <p className="small muted">
        Bigger changes wait here until you say yes. A few, such as tokens and updates, are approved at a terminal only.
      </p>
      {failed ? <StatusLine tone="warn">Approvals unavailable; trying again shortly</StatusLine> : null}
      {slug ? <HeldBookings slug={slug} /> : null}
      {slug ? <ValueSuggestions slug={slug} /> : null}
      <h2>
        Waiting for approval <span className="muted">({items.length})</span>
      </h2>
      {rows.length === 0 ? (
        nothing ? (
          <EmptyState complete title="Nothing waits for approval" />
        ) : null
      ) : (
        <ul className="approvals">
          {rows.map((item) => (
            <ApprovalRow key={item.id} item={item} now={now} selected={item.id === id} leaving={leaving.has(item.id)} />
          ))}
        </ul>
      )}
      {together.map(([helper, group]) => (
        <ApproveTogether key={helper} helper={helper} items={group} />
      ))}
      {ranOut.length > 0 ? (
        <>
          <h2>
            Ran out <span className="muted">({ranOut.length})</span>
          </h2>
          <p className="small muted">
            These were not approved in time. Ask again makes a new request with the same change, checked against today's
            settings; it still needs approving.
          </p>
          <ul className="approvals">
            {ranOut.map((item) => (
              <RanOutRow
                key={item.id}
                item={item}
                onAsked={() => {
                  refresh();
                  load();
                }}
              />
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
