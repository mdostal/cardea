// From a setup interview to working receptionists (S16-10, D105): one card per drafted receptionist, the
// answers nobody gave marked as assumed, every field editable, then the connections the drafts need, in order.
// The drafted words came from a conversation: they are shown only through `UntrustedText`, and a field left
// empty keeps the draft. "Create" sends `intake.apply`, which over the API only makes a pending approval:
// the batch is created after the signed-in person approves it on this page (D110).
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'wouter';
import { OperationError } from '../api/client';
import {
  type IntakeCard,
  type IntakeEdit,
  type IntakeHead,
  type OperationOutput,
  type Untrusted,
  untrustedAt,
} from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { START_PATH } from '../setup/Start';

const SAID = 'Said in the interview';

interface Review {
  data: OperationOutput<'intake.review'>;
  untrusted: Untrusted;
}

type Outcome = { kind: 'pending'; id: string } | { kind: 'created'; slugs: string[] };

const messageOf = (error: unknown, fallback: string) =>
  error instanceof OperationError || error instanceof Error ? error.message : fallback;

/** Drops the fields a person set back to the draft, and an edit with nothing left. */
function tidy(edits: Record<string, IntakeEdit>): IntakeEdit[] {
  return Object.values(edits).filter((edit) => Object.keys(edit).length > 1);
}

function Said({ untrusted, path }: { untrusted: Untrusted; path: string }) {
  const value = untrustedAt(untrusted, path);
  return value ? <UntrustedText text={value.text} source="party" truncated={value.truncated} label={SAID} /> : null;
}

function CardForm({
  card,
  index,
  untrusted,
  change,
}: {
  card: IntakeCard;
  index: number;
  untrusted: Untrusted;
  change: (patch: Partial<IntakeEdit>) => void;
}) {
  const at = `receptionists[${index}]`;
  const field = (name: string) => `intake-${card.id}-${name}`;
  /** A text field that changes the card when it is left; empty keeps the draft. */
  const text = (name: 'brand' | 'blurb') => (event: React.FocusEvent<HTMLInputElement>) => {
    const value = event.currentTarget.value.trim();
    change({ [name]: value === '' ? undefined : value });
  };
  return (
    <li className="card stack" data-card={card.id}>
      <h3>
        <code>{card.id}</code> <Said untrusted={untrusted} path={`${at}.label`} />
      </h3>
      {card.confirmed ? null : <StatusLine tone="warn">Not all of the read-back was agreed to</StatusLine>}

      <label className="lbl" htmlFor={field('slug')}>
        Short name
      </label>
      <input
        id={field('slug')}
        className="field"
        defaultValue={card.slug}
        onBlur={(event) => change({ slug: event.currentTarget.value.trim() || undefined })}
      />

      <span className="lbl">Brand as drafted</span>
      <Said untrusted={untrusted} path={`${at}.brand`} />
      <label className="lbl" htmlFor={field('brand')}>
        Change the brand
      </label>
      <input id={field('brand')} className="field" placeholder="Keep as drafted" onBlur={text('brand')} />

      <span className="lbl">Blurb as drafted</span>
      <Said untrusted={untrusted} path={`${at}.blurb`} />
      <label className="lbl" htmlFor={field('blurb')}>
        Change the blurb
      </label>
      <input id={field('blurb')} className="field" placeholder="Keep as drafted" onBlur={text('blurb')} />

      <label className="lbl" htmlFor={field('booking')}>
        Meetings
      </label>
      <select
        id={field('booking')}
        className="field"
        value={card.booking}
        onChange={(event) => change({ booking: event.currentTarget.value as IntakeCard['booking'] })}
      >
        <option value="off">Off</option>
        <option value="hold">Hold each one for a person</option>
        <option value="book">Book straight into the calendar</option>
      </select>

      <label className="lbl" htmlFor={field('audience')}>
        Serves
      </label>
      <select
        id={field('audience')}
        className="field"
        value={card.audience ?? ''}
        onChange={(event) => {
          const value = event.currentTarget.value;
          change({ audience: value === '' ? undefined : (value as 'outside' | 'inside') });
        }}
      >
        <option value="">Both, grants as they are</option>
        <option value="outside">People outside</option>
        <option value="inside">Your own people</option>
      </select>

      <label className="lbl" htmlFor={field('levels')}>
        Knowledge levels, comma separated
      </label>
      <input
        id={field('levels')}
        className="field"
        defaultValue={card.levels.join(',')}
        onBlur={(event) => {
          const levels = event.currentTarget.value
            .split(',')
            .map((level) => level.trim())
            .filter((level) => level !== '');
          change({ levels: levels.length === 0 ? undefined : levels });
        }}
      />

      <label className="opt">
        <input
          type="checkbox"
          checked={card.recording}
          onChange={(event) => change({ recording: event.currentTarget.checked })}
        />{' '}
        Record call audio (callers are told)
      </label>
      <label className="opt">
        <input
          type="checkbox"
          checked={card.answering}
          onChange={(event) => change({ answering: event.currentTarget.checked })}
        />{' '}
        Let it answer callers (a draft never does on its own)
      </label>
      <label className="opt">
        <input type="checkbox" onChange={(event) => change({ skip: event.currentTarget.checked || undefined })} /> Leave
        this one out
      </label>

      <p className="small muted">
        Type {card.type} · memory {card.memory}
        {card.sound ? ` · sound ${card.sound}` : ''}
        {card.edited.length > 0 ? ` · edited: ${card.edited.join(', ')}` : ''}
      </p>

      <h4>Answers</h4>
      <ul className="stack">
        {card.answers.map((answer, j) => (
          <li key={answer.item} data-answer={answer.item}>
            <span className="small">
              {answer.item}
              {answer.state === 'assumed' ? <strong data-testid="assumed"> (assumed)</strong> : null}
            </span>{' '}
            <Said untrusted={untrusted} path={`${at}.answers[${j}].value`} />
          </li>
        ))}
      </ul>
      {card.open_questions.length > 0 ? (
        <p className="small muted">Still open: {card.open_questions.join(', ')}</p>
      ) : null}
    </li>
  );
}

export function Interviews() {
  const { client } = useServices();
  const { slug } = useSelection();
  const [interviews, setInterviews] = useState<IntakeHead[] | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, IntakeEdit>>({});
  const [review, setReview] = useState<Review | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!slug) return;
    let live = true;
    setInterviews(null);
    setName(null);
    client
      .call('intake.list', { slug })
      .then((res) => {
        if (live && res.kind === 'done') setInterviews(res.data.interviews);
      })
      .catch((err: unknown) => live && setError(messageOf(err, 'Could not list the interviews.')));
    return () => {
      live = false;
    };
  }, [client, slug]);

  const load = useCallback(async () => {
    if (!slug || !name) return;
    setError(null);
    try {
      const list = tidy(edits);
      const res = await client.call('intake.review', { slug, name, ...(list.length > 0 ? { edits: list } : {}) });
      if (res.kind === 'done') setReview({ data: res.data, untrusted: res.untrusted });
    } catch (err) {
      setError(messageOf(err, 'Could not read the drafts.'));
    }
  }, [client, slug, name, edits]);

  useEffect(() => {
    void load();
  }, [load]);

  const open = (next: string) => {
    setName(next);
    setEdits({});
    setReview(null);
    setOutcome(null);
  };

  const change = (id: string) => (patch: Partial<IntakeEdit>) =>
    setEdits((all) => {
      const edit: IntakeEdit = { ...all[id], ...patch, id };
      for (const key of Object.keys(edit) as (keyof IntakeEdit)[]) if (edit[key] === undefined) delete edit[key];
      return { ...all, [id]: edit };
    });

  const apply = async () => {
    if (!slug || !name) return;
    setBusy(true);
    setError(null);
    try {
      const list = tidy(edits);
      const res = await client.call('intake.apply', { slug, name, ...(list.length > 0 ? { edits: list } : {}) });
      setOutcome(
        res.kind === 'pending_approval'
          ? { kind: 'pending', id: res.approval.id }
          : { kind: 'created', slugs: res.data.created.map((one) => one.slug) },
      );
    } catch (err) {
      setError(messageOf(err, 'The receptionists were not created.'));
    } finally {
      setBusy(false);
    }
  };

  if (!slug) {
    return (
      <section className="stack">
        <h1>Interviews</h1>
        <EmptyState title="No receptionist selected">Choose a receptionist in the top bar.</EmptyState>
      </section>
    );
  }

  const data = review?.data;
  return (
    <section className="stack" aria-labelledby="screen-title">
      <h1 id="screen-title">Interviews</h1>
      <p className="small muted">
        Review what a setup interview drafted, change anything, and create all the receptionists at once. They are
        created only after you approve the whole batch; the connections come after.
      </p>
      {error ? <StatusLine tone="warn">{error}</StatusLine> : null}

      {interviews === null ? null : interviews.length === 0 ? (
        <EmptyState title="No interviews yet">
          <Link href={START_PATH}>Say what you want in the setup chat</Link>, and your assistants are drafted from it.
        </EmptyState>
      ) : (
        <ul className="row wrap" aria-label="Interviews">
          {interviews.map((one) => (
            <li key={one.name}>
              <Button
                variant={one.name === name ? 'primary' : 'secondary'}
                aria-pressed={one.name === name}
                onClick={() => open(one.name)}
              >
                {one.name} ({one.receptionists})
              </Button>
            </li>
          ))}
        </ul>
      )}

      {data && review ? (
        <>
          <h2>
            Receptionists <span className="muted">({data.receptionists.length})</span>
          </h2>
          <ul className="stack">
            {data.receptionists.map((card, index) => (
              <CardForm
                key={`${name}-${card.id}`}
                card={card}
                index={index}
                untrusted={review.untrusted}
                change={change(card.id)}
              />
            ))}
          </ul>
          {data.skipped.length > 0 ? (
            <p className="small">
              Left out:{' '}
              {data.skipped.map((id) => (
                <Button key={id} variant="secondary" onClick={() => change(id)({ skip: undefined })}>
                  Put {id} back
                </Button>
              ))}
            </p>
          ) : null}

          {data.connections.length > 0 ? (
            <>
              <h2>Then connect, in this order</h2>
              <ol aria-label="Connections">
                {data.connections.map((one) => (
                  <li key={one.connection} data-connection={one.connection}>
                    <strong>{one.title}</strong>: {one.connected ? 'already connected, kept' : one.why}
                  </li>
                ))}
              </ol>
            </>
          ) : null}

          {outcome?.kind === 'pending' ? (
            <div className="card">
              <p>Nothing is created yet. Read it once more, then approve.</p>
              <ApproveHere
                id={outcome.id}
                onApproved={(data) => {
                  const made = (data as Partial<OperationOutput<'intake.apply'>> | null)?.created ?? [];
                  setOutcome({ kind: 'created', slugs: made.map((one) => one.slug) });
                }}
                onRefused={() => setOutcome(null)}
              />
            </div>
          ) : outcome?.kind === 'created' ? (
            <StatusLine tone="ok">
              Created{outcome.slugs.length > 0 ? ` ${outcome.slugs.join(', ')}` : ''}. Talk to each one next, then
              connect what it needs under Settings.
            </StatusLine>
          ) : (
            <Button disabled={busy || data.receptionists.length === 0} onClick={() => void apply()}>
              Create {data.receptionists.length} receptionist{data.receptionists.length === 1 ? '' : 's'}
            </Button>
          )}
        </>
      ) : null}
      <TestCallStatus key={slug} />
    </section>
  );
}

function TestCallStatus() {
  const { client } = useServices();
  const [page, setPage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    setBusy(true);
    setError(null);
    setPage(null);
    try {
      const res = await client.call('intake.test_calls', {});
      if (res.kind === 'done') setPage(res.data.page);
    } catch (err) {
      setError(messageOf(err, 'Could not load test calls.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="stack" aria-label="Test calls">
      <h2>Test calls</h2>
      <p>Once they are created, check how each one did on its test calls.</p>
      <Button variant="secondary" disabled={busy} onClick={() => void refresh()}>
        {busy ? 'Loading test calls…' : page === null ? 'Show test calls' : 'Refresh test calls'}
      </Button>
      {error ? <StatusLine tone="warn">{error}</StatusLine> : null}
      {page === null ? null : <output className="untrusted">{page}</output>}
    </section>
  );
}
