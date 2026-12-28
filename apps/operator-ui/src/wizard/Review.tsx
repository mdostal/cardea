// The review step: what will be created or changed, one short card per section with only its decisions
// (`wizard.next` returns those cards, PANT-3165), then apply. Apply runs through ConfirmButton, so a write that
// answers `confirm_required` shows the exact text and is resent with it. An approval-required change
// (D41) answers 202: nothing changed yet, and the person approves it right here (D110).
import { type ReactNode, useState } from 'react';
import { Link } from 'wouter';
import { type CallResult, type Confirm, OperationError, type PendingApproval } from '../api/client';
import { ApproveHere } from '../app/ApproveHere';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';

export const WAITING = 'Waiting for approval';
export const APPROVALS_PATH = '/approvals';

type Outcome =
  | { kind: 'idle' }
  | { kind: 'applied'; next: string | null; changed: boolean }
  | { kind: 'pending'; approval: PendingApproval }
  | { kind: 'failed'; message: string };

/** One card of the review: a section's title and its decisions. */
export interface ReviewCard {
  title: string;
  lines: readonly string[];
}

export interface ReviewProps {
  cards: readonly ReviewCard[];
  /** The label of the apply action ("Create", "Apply"). */
  label: string;
  /** Runs the existing operations that apply the answers; the last result is shown. */
  apply(confirm: Confirm): Promise<CallResult<{ next?: string }>>;
  onBack?: () => void;
  /** Said once a settings change was applied, in place of the terminal command that comes next. */
  after?: (changed: boolean) => ReactNode;
  /** Reads what an approved change answered, as `apply` does for one that needed no approval. */
  taken?: (data: { next?: string }) => string | null;
  /**
   * Shown instead of the review once the answers were applied, with the `next` command the apply answered:
   * the new receptionist's finished page (PANT-3321).
   */
  finished?: (next: string | null) => ReactNode;
}

/** False only when the operation says nothing is different now. */
const changedBy = (data: unknown) => (data as { changed?: unknown } | undefined)?.changed !== false;

const nextOf = (data: { next?: string }) => (typeof data.next === 'string' ? data.next : null);

export function Review({ cards, label, apply, onBack, after, taken, finished: finishedPage }: ReviewProps) {
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' });

  const run = async (confirm: Confirm) => {
    try {
      const result = await apply(confirm);
      setOutcome(
        result.kind === 'pending_approval'
          ? { kind: 'pending', approval: result.approval }
          : { kind: 'applied', next: nextOf(result.data), changed: changedBy(result.data) },
      );
    } catch (error) {
      setOutcome({
        kind: 'failed',
        message: error instanceof OperationError ? error.message : 'Not applied; try again.',
      });
    }
  };

  const approved = (answer: unknown) => {
    const data = (answer ?? {}) as { next?: string };
    setOutcome({ kind: 'applied', next: taken ? taken(data) : nextOf(data), changed: changedBy(data) });
  };

  const finished = outcome.kind === 'applied' || outcome.kind === 'pending';
  if (outcome.kind === 'applied' && finishedPage) return finishedPage(outcome.next);

  return (
    <section className="review" aria-labelledby="review-title">
      <h2 id="review-title">Review</h2>
      <p>Check this before anything is made. Go back to change something.</p>
      <section className="review-cards" aria-label="Changes">
        {cards.map((card) => (
          <section key={card.title} className="card review-card" aria-label={card.title}>
            <h3>{card.title}</h3>
            <ul className="review-lines">
              {card.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </section>
        ))}
      </section>
      {outcome.kind === 'applied' ? (
        after ? (
          <div className="review-after">{after(outcome.changed)}</div>
        ) : (
          <StatusLine tone="ok">Applied.{outcome.next ? ` Next: ${outcome.next}` : null}</StatusLine>
        )
      ) : null}
      {outcome.kind === 'pending' ? (
        <div className="pending-approval" data-approval={outcome.approval.id}>
          <StatusLine tone="warn">{WAITING}. Nothing changed yet.</StatusLine>
          <ApproveHere id={outcome.approval.id} onApproved={approved} />
          <p className="small">
            <Link href={APPROVALS_PATH}>See approvals</Link>
          </p>
        </div>
      ) : null}
      {outcome.kind === 'failed' ? <StatusLine tone="bad">{outcome.message}</StatusLine> : null}
      <div className="actions">
        {onBack && !finished ? (
          <Button variant="secondary" onClick={onBack}>
            Back
          </Button>
        ) : (
          <span />
        )}
        {finished ? null : <ConfirmButton label={label} run={run} />}
      </div>
    </section>
  );
}
