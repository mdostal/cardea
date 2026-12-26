// The approvals queue (D41, D110): what waits, when it expires, and Approve or Turn it down for each. What is decided
// at a terminal only shows its command (`ApproveHere`).
//
// `/approvals/:id` marks that approval and scrolls to it: an approval push lands here (s12-push).
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'wouter';
import { ApproveHere } from '../app/ApproveHere';
import { type ApprovalItem, useApprovals } from '../app/approvals';
import { useNameOf } from '../app/receptionists';
import { useSelection } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { HeldBookings } from '../inbox/HeldBookings';
import { useHeldRequests } from '../meetings/held';
import { ValueSuggestions } from '../value/ValueSuggestions';

export const TERMINAL_HINT = 'Or at a terminal on the machine that runs Cardea:';

/** The exact command shown and copied for an approval. */
export function approveCommand(id: string): string {
  return `cardea approve ${id}`;
}

const SURFACES: Record<string, string> = {
  api: 'the operator API (this app or another API client)',
  mcp: 'an MCP client',
  cli: 'the terminal',
};

export function surfaceLabel(surface: string): string {
  return SURFACES[surface] ?? surface;
}

/** `m:ss` (or `h:mm:ss`) left until `expiresAt`; never negative. */
export function countdown(expiresAt: number, now: number): string {
  const total = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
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

export function ApprovalRow({ item, now, selected }: { item: ApprovalItem; now: number; selected: boolean }) {
  const left = countdown(item.expiresAt, now);
  const nameOf = useNameOf();
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (selected) row.current?.scrollIntoView?.({ block: 'center' });
  }, [selected]);
  return (
    <li
      ref={row}
      className={selected ? 'card approval selected' : 'card approval'}
      data-approval-id={item.id}
      aria-current={selected ? 'true' : undefined}
    >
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
      <p className="small muted">
        {item.receptionist_slug ? <>For {nameOf(item.receptionist_slug)} · </> : null}
        Asked from: <span data-testid="approval-surface">{surfaceLabel(item.surface)}</span> · expires in{' '}
        <time dateTime={new Date(item.expiresAt).toISOString()} data-testid="approval-countdown">
          {left}
        </time>
      </p>
      <ApproveHere key={item.outdated ?? ''} id={item.id} brief label={item.operation ?? item.id} />
      {item.outdated ? null : (
        <details>
          <summary className="small">{TERMINAL_HINT}</summary>
          <p className="small muted">
            <code className="approval-id">{item.id}</code>
            {item.operation ? ` ${item.operation}` : null}
          </p>
          <CopyCommand command={approveCommand(item.id)} />
        </details>
      )}
    </li>
  );
}

export function Approvals() {
  const { items, now, loaded, failed } = useApprovals();
  const { id } = useParams<{ id?: string }>();
  const { slug } = useSelection();
  const held = useHeldRequests(slug);
  // A held booking waits for a yes too (PANT-3419): it shows here as well as on Home and in Mail threads.
  const nothing = loaded && items.length === 0 && held.loaded && held.held.length === 0;
  return (
    <section aria-labelledby="screen-title">
      <h1 id="screen-title">Approvals</h1>
      <p className="small muted">
        Bigger changes (switching answering on, raising the level, adapters, the fixed rules, recording) wait here until
        you approve them. A few, such as tokens and updates, are approved at a terminal only.
      </p>
      {failed ? <StatusLine tone="warn">Approvals unavailable; trying again shortly</StatusLine> : null}
      {slug ? <HeldBookings slug={slug} /> : null}
      {slug ? <ValueSuggestions slug={slug} /> : null}
      <h2>
        Waiting for approval <span className="muted">({items.length})</span>
      </h2>
      {items.length === 0 ? (
        nothing ? (
          <EmptyState title="Nothing waits for approval" />
        ) : null
      ) : (
        <ul className="approvals">
          {items.map((item) => (
            <ApprovalRow key={item.id} item={item} now={now} selected={item.id === id} />
          ))}
        </ul>
      )}
    </section>
  );
}
