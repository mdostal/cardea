// The value rating of a booking or a mail thread, with every reason and its source (s21-value-rating,
// PANT-3402). Operator only: it reads `value.ratings.list`, a read_sensitive operation. Fact notes, bands
// and red flags are fixed words from code; where a fact was found, a guest's claims and a thread's id came
// from outside and are shown only through `UntrustedText`, never as HTML.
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

export function ValueReasons({ rated, untrusted }: { rated: RatedItem; untrusted: Untrusted }) {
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
    </details>
  );
}
