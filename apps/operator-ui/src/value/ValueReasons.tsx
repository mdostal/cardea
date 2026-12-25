// The value rating of a booking or a mail thread, with every reason and its source (s21-value-rating,
// PANT-3402). Operator only: it reads `value.ratings.list`, a read_sensitive operation. Fact notes, bands
// and red flags are fixed words from code; where a fact was found, a guest's claims and a thread's id came
// from outside and are shown only through `UntrustedText`, never as HTML.
//
// "Worth it?" (s21-value-feedback, PANT-3407): after the call the operator marks the item yes or no with
// `value.feedback.mark`. When three marks of one kind point the same way, the operation proposes a value
// policy change as a pending approval with its replay count; the card says so, and nothing changes until a
// person approves it on the Approvals screen or at the terminal.
import { useCallback, useEffect, useState } from 'react';
import { type Untrusted, untrustedAt, type ValueBand, type ValueRatingRow } from '../api/operations';
import { useServices } from '../app/services';
import { StatusLine, type Tone } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';

const BAND_TEXT: Record<ValueBand, string> = {
  operator: 'For you',
  together: 'For you and the assistant together',
  assistant: 'For the assistant',
};
const BAND_TONE: Record<ValueBand, Tone> = { operator: 'ok', together: 'info', assistant: 'warn' };
const SOURCE_TEXT = { brief: 'brief', request: 'request', history: 'contact history' } as const;

export interface RatedItem {
  rating: ValueRatingRow;
  /** Its path in the answer, which keys its outside text: `ratings[3]`. */
  at: string;
}

export interface ValueRatings {
  untrusted: Untrusted;
  /** Bookings by id. */
  bookings: ReadonlyMap<string, RatedItem>;
  /** Threads by `connection` and thread id, joined by a newline. */
  threads: ReadonlyMap<string, RatedItem>;
}

export const threadKey = (connection: string, thread: string) => `${connection}\n${thread}`;

/** The current ratings of one receptionist; null until loaded or when the operation is unavailable. */
export function useValueRatings(slug: string | null, item: 'booking' | 'thread', refresh: unknown = null) {
  const { client } = useServices();
  const [ratings, setRatings] = useState<ValueRatings | null>(null);
  const load = useCallback(async () => {
    if (!slug) return;
    try {
      const result = await client.call('value.ratings.list', { slug, item, limit: 500 });
      if (result.kind !== 'done') return;
      const bookings = new Map<string, RatedItem>();
      const threads = new Map<string, RatedItem>();
      result.data.ratings.forEach((rating, index) => {
        const at = `ratings[${index}]`;
        const id = untrustedAt(result.untrusted, `${at}.id`)?.text ?? rating.id;
        if (!id) return;
        if (rating.item === 'booking') bookings.set(id, { rating, at });
        else threads.set(threadKey(rating.connection, id), { rating, at });
      });
      setRatings({ untrusted: result.untrusted, bookings, threads });
    } catch {
      // Ratings are extra: keep quiet when the operation is unavailable on this listener.
    }
  }, [client, slug, item]);
  // Load again whenever the caller's own list was loaded again (`refresh` changes).
  useEffect(() => {
    void refresh;
    void load();
  }, [load, refresh]);
  useEffect(() => {
    if (!slug) setRatings(null);
  }, [slug]);
  return ratings;
}

type Marked = { tone: Tone; text: string };

/** The Yes and No buttons, and what became of the last mark. */
function WorthIt({ slug, rated, untrusted }: { slug: string; rated: RatedItem; untrusted: Untrusted }) {
  const { client } = useServices();
  const [busy, setBusy] = useState(false);
  const [marked, setMarked] = useState<Marked | null>(null);
  const { rating, at } = rated;
  const id = untrustedAt(untrusted, `${at}.id`)?.text ?? rating.id;
  const mark = async (worth_it: boolean) => {
    if (!id) return;
    setBusy(true);
    try {
      const result = await client.call('value.feedback.mark', {
        slug,
        item: rating.item,
        id,
        worth_it,
        ...(rating.item === 'thread' ? { connection: rating.connection } : {}),
      });
      if (result.kind !== 'done') return;
      const { proposal } = result.data;
      const said = worth_it ? 'Marked worth it.' : 'Marked not worth it.';
      setMarked(
        proposal
          ? {
              tone: 'info',
              text: `${said} Your marks propose a value policy change (${proposal.replay_moved} past item${proposal.replay_moved === 1 ? '' : 's'} would move). It waits for your approval on the Approvals screen; nothing changes until then.`,
            }
          : { tone: 'ok', text: said },
      );
    } catch (error) {
      setMarked({ tone: 'bad', text: error instanceof Error ? error.message : 'The mark was not saved.' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <fieldset className="value-worth-it" data-value-worth-it>
      <legend>Was the call worth it?</legend>
      <button type="button" disabled={busy} onClick={() => void mark(true)}>
        Yes
      </button>{' '}
      <button type="button" disabled={busy} onClick={() => void mark(false)}>
        No
      </button>
      {marked ? (
        <StatusLine still tone={marked.tone}>
          {marked.text}
        </StatusLine>
      ) : null}
    </fieldset>
  );
}

export function ValueReasons({
  rated,
  untrusted,
  slug = null,
}: {
  rated: RatedItem;
  untrusted: Untrusted;
  /** The receptionist, which turns on the worth-it mark; without it the panel only reads. */
  slug?: string | null;
}) {
  const { rating, at } = rated;
  return (
    <details className="value-reasons small" data-value-band={rating.band} data-value-score={rating.score}>
      <summary>
        Value {rating.score}/100 · {BAND_TEXT[rating.band]}
        {rating.thin ? ' · thin (one source only)' : ''}
        {rating.hold === 'decline_hold' ? ' · held for a decline' : ''}
        {rating.red_flags.length > 0 ? ` · ${rating.red_flags.length} red flag` : ''}
        {rating.red_flags.length > 1 ? 's' : ''}
      </summary>
      <StatusLine still tone={BAND_TONE[rating.band]}>
        Kind of request: {rating.kind === 'unknown' ? 'not known' : rating.kind.replaceAll('_', ' ')}. Rated{' '}
        <time dateTime={rating.rated_at}>{new Date(rating.rated_at).toLocaleString()}</time>, version {rating.version}.
      </StatusLine>
      <ul aria-label="Reasons">
        {rating.reasons.map((reason, i) => {
          const found = untrustedAt(untrusted, `${at}.reasons[${i}].found_in`);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: a reason has no id; its place is fixed per version
            <li key={`${reason.fact}-${i}`} data-value-fact={reason.fact}>
              <strong>
                {reason.points > 0 ? '+' : ''}
                {reason.points}
              </strong>{' '}
              {reason.note} <span className="muted">(source: {SOURCE_TEXT[reason.source]})</span>
              {found ? <UntrustedText inline label="Found in" source="party" text={found.text} /> : null}
            </li>
          );
        })}
      </ul>
      {rating.red_flags.length > 0 ? (
        <ul aria-label="Red flags">
          {rating.red_flags.map((flag) => (
            <li key={flag.flag} data-value-flag={flag.flag}>
              {flag.note}
            </li>
          ))}
        </ul>
      ) : null}
      {rating.claims.length > 0 ? (
        <section aria-label="Claims">
          <p className="muted">What the guest says about themselves (0 points):</p>
          {rating.claims.map((_, i) => {
            const claim = untrustedAt(untrusted, `${at}.claims[${i}].text`);
            return claim ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: claims have no id of their own
              <UntrustedText key={i} inline label="Claim" source="party" text={claim.text} />
            ) : null;
          })}
        </section>
      ) : null}
      {slug ? <WorthIt slug={slug} rated={rated} untrusted={untrusted} /> : null}
    </details>
  );
}
