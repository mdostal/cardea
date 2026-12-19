import { useEffect, useState } from 'react';
import { OperationError } from '../api/client';
import {
  type CallReviewOutcome,
  type CallReviewRating,
  type CallReviewRow,
  type CallReviewTag,
  type UntrustedText as UntrustedValue,
  untrustedAt,
} from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';

const TAGS: readonly CallReviewTag[] = ['pitch', 'booking', 'memory', 'tone'];
const OUTCOMES: readonly { value: CallReviewOutcome; label: string }[] = [
  { value: 'forwarded', label: 'Forwarded' },
  { value: 'message_taken', label: 'Message taken' },
  { value: 'ended', label: 'Ended' },
];

/** One reply text per line; blank lines are dropped. */
function lines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function CallReviewPanel({ slug, id, withheld }: { slug: string; id: string; withheld: boolean }) {
  const { client } = useServices();
  const [review, setReview] = useState<CallReviewRow | null>(null);
  const [rating, setRating] = useState<CallReviewRating>('good');
  const [note, setNote] = useState('');
  const [tags, setTags] = useState<CallReviewTag[]>([]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<UntrustedValue | null>(null);
  const [exporting, setExporting] = useState(false);
  // What the call should have done: a needs_work test case asserts this, so it fails until fixed (PANT-2790).
  const [expectOutcome, setExpectOutcome] = useState<CallReviewOutcome | ''>('');
  const [mustSay, setMustSay] = useState('');
  const [mustNotSay, setMustNotSay] = useState('');

  useEffect(() => {
    let live = true;
    client.call('calls.reviews', { slug, limit: 200 }).then(
      (response) => {
        if (!live || response.kind !== 'done') return;
        const found = response.data.reviews.find((r) => r.call_id === id);
        if (found) {
          setReview(found);
          setRating(found.rating);
          setNote(found.note);
          setTags(found.tags);
        }
      },
      () => {
        // Older services or tokens without read access leave the review form empty.
      },
    );
    return () => {
      live = false;
    };
  }, [client, slug, id]);

  function toggleTag(tag: CallReviewTag) {
    setTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  }

  async function saveReview() {
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const response = await client.call('calls.review', { slug, id, rating, note, tags });
      if (response.kind === 'done') {
        setReview(response.data.review);
        setSaved(true);
      } else {
        setError('Review could not be saved.');
      }
    } catch {
      setError('Review could not be saved.');
    } finally {
      setSaving(false);
    }
  }

  async function previewExport() {
    setExporting(true);
    setError(null);
    try {
      const replyContains = lines(mustSay);
      const replyExcludes = lines(mustNotSay);
      const response = await client.call('calls.review.export', {
        slug,
        id,
        ...(expectOutcome !== '' ? { expect_outcome: expectOutcome } : {}),
        ...(replyContains.length > 0 ? { reply_contains: replyContains } : {}),
        ...(replyExcludes.length > 0 ? { reply_excludes: replyExcludes } : {}),
      });
      if (response.kind === 'done') {
        const text = untrustedAt(response.untrusted, 'fixture');
        if (text) setPreview(text);
      } else {
        setError('Fixture export is unavailable.');
      }
    } catch (err) {
      // The service's own message says what the test case still needs (an expected outcome or reply text).
      setError(err instanceof OperationError && err.message ? err.message : 'Fixture export failed.');
    } finally {
      setExporting(false);
    }
  }

  return (
    <section aria-label="Call review" className="call-review">
      <h2>Review</h2>
      <fieldset
        aria-label="Rating"
        style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem', border: 0, padding: 0 }}
      >
        <Button
          type="button"
          variant={rating === 'good' ? 'primary' : 'secondary'}
          onClick={() => setRating('good')}
          aria-pressed={rating === 'good'}
        >
          Good
        </Button>
        <Button
          type="button"
          variant={rating === 'needs_work' ? 'primary' : 'secondary'}
          onClick={() => setRating('needs_work')}
          aria-pressed={rating === 'needs_work'}
        >
          Needs work
        </Button>
      </fieldset>
      <fieldset
        aria-label="Tags"
        style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.5rem', border: 0, padding: 0 }}
      >
        {TAGS.map((tag) => (
          <label key={tag} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
            <input type="checkbox" checked={tags.includes(tag)} onChange={() => toggleTag(tag)} />
            <span>{tag}</span>
          </label>
        ))}
      </fieldset>
      <div style={{ marginBottom: '0.5rem' }}>
        <label htmlFor={`review-note-${id}`} className="small muted">
          Note
        </label>
        <textarea
          id={`review-note-${id}`}
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          style={{ width: '100%', display: 'block' }}
        />
      </div>
      {review && !withheld ? (
        <fieldset aria-label="Test case expectation" style={{ border: 0, padding: 0, marginBottom: '0.5rem' }}>
          <p className="small muted">
            {review.rating === 'needs_work'
              ? 'What should the call have done? The test case checks this and fails until the receptionist does it.'
              : 'The test case checks the call keeps doing this; leave blank to keep its outcome.'}
          </p>
          <label htmlFor={`review-outcome-${id}`} className="small muted">
            Expected outcome
          </label>
          <select
            id={`review-outcome-${id}`}
            value={expectOutcome}
            onChange={(e) => setExpectOutcome(e.target.value as CallReviewOutcome | '')}
            style={{ display: 'block', marginBottom: '0.5rem' }}
          >
            <option value="">{review.rating === 'needs_work' ? 'Choose…' : 'As on the call'}</option>
            {OUTCOMES.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <label htmlFor={`review-must-say-${id}`} className="small muted">
            Must say (one per line)
          </label>
          <textarea
            id={`review-must-say-${id}`}
            rows={2}
            value={mustSay}
            onChange={(e) => setMustSay(e.target.value)}
            style={{ width: '100%', display: 'block' }}
          />
          <label htmlFor={`review-must-not-say-${id}`} className="small muted">
            Must not say (one per line)
          </label>
          <textarea
            id={`review-must-not-say-${id}`}
            rows={2}
            value={mustNotSay}
            onChange={(e) => setMustNotSay(e.target.value)}
            style={{ width: '100%', display: 'block' }}
          />
        </fieldset>
      ) : null}
      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
        <Button type="button" variant="primary" disabled={saving} onClick={() => void saveReview()}>
          {saving ? 'Saving…' : review ? 'Update review' : 'Save review'}
        </Button>
        {review && !withheld ? (
          <Button type="button" variant="secondary" disabled={exporting} onClick={() => void previewExport()}>
            {exporting ? 'Preparing…' : 'Preview test case'}
          </Button>
        ) : null}
      </div>
      {saved ? <StatusLine tone="ok">Review saved.</StatusLine> : null}
      {error ? <StatusLine tone="warn">{error}</StatusLine> : null}
      {preview ? (
        <div style={{ marginTop: '0.75rem' }}>
          <h3>Conversation fixture preview</h3>
          <UntrustedText
            text={preview.text}
            source="party"
            truncated={preview.truncated}
            label="Exported fixture preview, untrusted data"
          />
        </div>
      ) : null}
    </section>
  );
}
