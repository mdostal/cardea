// How the call ended: forwarded (and whether the target answered), message taken (with a link to
// the message), or ended and why. It takes the controls' place and stays until the next call.
import { Link } from 'wouter';
import type { Outcome } from './reduce';
import { outcomeText } from './text';

export function messageHref(id: string): string {
  return `/messages?id=${encodeURIComponent(id)}`;
}

export function OutcomeCard({ outcome }: { outcome: Outcome }) {
  const { title, detail } = outcomeText(outcome);
  return (
    <section className="outcome-card" aria-label="Call outcome" data-outcome={outcome.outcome}>
      <h2>{title}</h2>
      {detail ? <p className="detail">{detail}</p> : null}
      {outcome.outcome === 'message_taken' && outcome.messageId ? (
        <Link href={messageHref(outcome.messageId)}>Open the message</Link>
      ) : null}
    </section>
  );
}
