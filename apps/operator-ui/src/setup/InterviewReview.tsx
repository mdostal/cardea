// What a setup interview drafted, to read, change and create (S16-10, D105): one card per receptionist, the answers
// nobody gave marked as assumed, then the connections the drafts need, in order. It sits on the Interviews page and
// at the end of the setup talk (PANT-3461). The drafted words came from a conversation: they are shown as text only,
// through `UntrustedText` or in the box they are edited in. "Create" sends `intake.apply`, which over the API only
// makes a pending approval: the batch is created after the signed-in person approves it on this page (D110).
import { type FocusEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { OperationError } from '../api/client';
import { type IntakeCard, type IntakeEdit, type OperationOutput, type Untrusted, untrustedAt } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { OpeningChoice } from '../customize/OpeningChoice';
import { itemLabel } from './interview-items';

const SAID = 'Said in the interview';

interface Review {
  data: OperationOutput<'intake.review'>;
  untrusted: Untrusted;
}

type Outcome = { kind: 'pending'; id: string } | { kind: 'created'; names: string[] };

const NOT_USABLE =
  'Something on a card cannot be used as it is. Look at the short name under More details: small letters, digits and dashes only, and not one you use already.';

const WHY: Readonly<Record<string, string>> = {
  forbidden: 'This browser may not do that. Sign in as the owner.',
  unauthorized: 'You are signed out. Sign in again.',
  network: 'Cardea did not answer. See that it is running, then try again.',
};

/** Why it was refused, in plain words. An answer that is only its code says nothing, and nobody types a command here. */
function refusal(error: unknown, what: string): string {
  if (!(error instanceof OperationError)) return `${what} Try again.`;
  const only = error.message === error.code.replaceAll('_', ' ');
  const why = WHY[error.code] ?? (only ? (error.code === 'invalid_input' ? NOT_USABLE : 'Try again.') : undefined);
  return `${what} ${why ?? error.message.replace(/;[^;.]*\bcardea [^.]*/g, '')}`;
}

/** `Robin`, `Robin and Ada`, `Robin, Ada and Sam`. */
const inWords = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/**
 * The card as the page draws it: a menu or tick box shows the person's choice at once, not when the review comes back
 * with it (PANT-3515).
 */
function chosen(card: IntakeCard, edit: IntakeEdit | undefined): IntakeCard {
  if (edit === undefined) return card;
  return {
    ...card,
    ...(edit.booking === undefined ? {} : { booking: edit.booking }),
    ...(edit.audience === undefined ? {} : { audience: edit.audience }),
    ...(edit.recording === undefined ? {} : { recording: edit.recording }),
    ...(edit.answering === undefined ? {} : { answering: edit.answering }),
  };
}

/** Drops the fields a person set back to the draft, and an edit with nothing left. */
function tidy(edits: Record<string, IntakeEdit>): IntakeEdit[] {
  return Object.values(edits).filter((edit) => Object.keys(edit).length > 1);
}

function Said({ untrusted, path }: { untrusted: Untrusted; path: string }) {
  const value = untrustedAt(untrusted, path);
  return value ? (
    <UntrustedText text={value.text} source="party" truncated={value.truncated} label={SAID} said="" />
  ) : null;
}

/** A longer drafted text, edited in place. A draft too long to show whole is shown, and only replaced as a whole. */
function Drafted({
  id,
  untrusted,
  path,
  rows,
  label,
  change,
}: {
  id: string;
  untrusted: Untrusted;
  path: string;
  rows: number;
  label?: string;
  change(value: string): void;
}) {
  const drafted = untrustedAt(untrusted, path);
  const [first] = useState(drafted?.truncated ? '' : (drafted?.text ?? ''));
  const kept = useRef(first);
  const box = {
    id,
    'aria-label': label,
    className: 'field',
    defaultValue: first,
    placeholder: drafted?.truncated ? 'Keep as drafted' : undefined,
    onBlur: (event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const value = event.currentTarget.value.trim();
      if (value === kept.current.trim()) return;
      kept.current = value;
      change(value);
    },
  };
  return (
    <>
      {drafted?.truncated ? <UntrustedText text={drafted.text} source="party" truncated label={SAID} said="" /> : null}
      {rows === 1 ? <input {...box} /> : <textarea {...box} rows={rows} />}
    </>
  );
}

/** What callers may hear, word for word. The boxes stay as drafted until one is changed; an emptied one is left out. */
function FactBoxes({
  card,
  at,
  untrusted,
  change,
}: {
  card: IntakeCard;
  at: string;
  untrusted: Untrusted;
  change: (patch: Partial<IntakeEdit>) => void;
}) {
  const [facts, setFacts] = useState(() =>
    card.facts.map((_, index) => ({
      title: untrustedAt(untrusted, `${at}.facts[${index}].title`)?.text ?? '',
      body: untrustedAt(untrusted, `${at}.facts[${index}].body`)?.text ?? '',
    })),
  );
  const save = (next: { title: string; body: string }[]) => {
    setFacts(next);
    change({ facts: next.filter(({ body }) => body !== '') });
  };
  return (
    <fieldset className="stack">
      <legend className="lbl">What callers may hear</legend>
      <p className="small muted">
        It answers from these and from the public facts under Knowledge, and from nothing else. Empty a box to leave it
        out.
      </p>
      {facts.map((fact, index) => (
        // The boxes keep their place, so their place is their identity.
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list
        <label key={index} className="lbl">
          {fact.title}
          <textarea
            className="field"
            rows={2}
            defaultValue={fact.body}
            onBlur={(event) => {
              const body = event.currentTarget.value.trim();
              if (body !== fact.body) save(facts.map((one, at) => (at === index ? { ...one, body } : one)));
            }}
          />
        </label>
      ))}
      <Button variant="secondary" onClick={() => setFacts([...facts, { title: `Also ${facts.length + 1}`, body: '' }])}>
        Add something
      </Button>
    </fieldset>
  );
}

/** One question of the card: its label and its box, side by side with another where there is room. */
function Ask({
  id,
  label,
  wide = false,
  children,
}: {
  id: string;
  label: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={wide ? 'ask wide' : 'ask'}>
      <label className="lbl" htmlFor={id}>
        {label}
      </label>
      {children}
    </div>
  );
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
  return (
    <li className="card stack" data-card={card.id}>
      <h3>
        <Said untrusted={untrusted} path={`${at}.label`} />
      </h3>
      {card.confirmed ? null : (
        <StatusLine tone="warn">You did not say yes to all of this one yet. Read it once more.</StatusLine>
      )}

      <div className="asks">
        <Ask id={field('assistant')} label="Its name">
          <Drafted
            id={field('assistant')}
            untrusted={untrusted}
            path={`${at}.assistant`}
            rows={1}
            change={(assistant) => change({ assistant: assistant || undefined })}
          />
        </Ask>
        <Ask id={field('brand')} label="Company, or Personal">
          <Drafted
            id={field('brand')}
            untrusted={untrusted}
            path={`${at}.brand`}
            rows={1}
            change={(brand) => change({ brand: brand || undefined })}
          />
        </Ask>
        <Ask id={field('audience')} label="Who it is for">
          <select
            id={field('audience')}
            className="field"
            value={card.audience ?? ''}
            onChange={(event) => {
              const value = event.currentTarget.value;
              change({ audience: value === '' ? undefined : (value as 'outside' | 'inside') });
            }}
          >
            <option value="">Everybody</option>
            <option value="outside">People outside</option>
            <option value="inside">Your own people</option>
          </select>
        </Ask>
        <Ask id={field('booking')} label="Meetings">
          <select
            id={field('booking')}
            className="field"
            value={card.booking}
            onChange={(event) => change({ booking: event.currentTarget.value as IntakeCard['booking'] })}
          >
            <option value="off">It does not book</option>
            <option value="hold">It asks you first</option>
            <option value="book">It books at once</option>
          </select>
        </Ask>
        <Ask id={field('blurb')} label="What it is there for" wide>
          <Drafted
            id={field('blurb')}
            untrusted={untrusted}
            path={`${at}.blurb`}
            rows={2}
            change={(blurb) => change({ blurb: blurb || undefined })}
          />
        </Ask>
      </div>

      <OpeningChoice
        key={card.audience ?? ''}
        value={untrustedAt(untrusted, `${at}.opening`)?.text ?? ''}
        name={untrustedAt(untrusted, `${at}.assistant`)?.text ?? ''}
        company={untrustedAt(untrusted, `${at}.brand`)?.text ?? ''}
        inside={card.audience === 'inside'}
        onChange={(opening) => change({ opening: opening || undefined })}
      />

      <FactBoxes card={card} at={at} untrusted={untrusted} change={change} />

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
        Let it answer callers as soon as they can reach it
      </label>
      <label className="opt">
        <input type="checkbox" onChange={(event) => change({ skip: event.currentTarget.checked || undefined })} /> Leave
        this one out
      </label>

      <details>
        <summary className="small">More details</summary>
        <label className="lbl" htmlFor={field('playbook')}>
          How it handles a conversation (only it reads this)
        </label>
        <Drafted
          id={field('playbook')}
          untrusted={untrusted}
          path={`${at}.playbook`}
          rows={5}
          change={(playbook) => change({ playbook })}
        />
        <label className="lbl" htmlFor={field('slug')}>
          Short name
        </label>
        <input
          id={field('slug')}
          className="field"
          defaultValue={card.slug}
          onBlur={(event) => change({ slug: event.currentTarget.value.trim() || undefined })}
        />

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

        <p className="small muted">
          Type {card.type} · memory {card.memory}
          {card.sound ? ` · sound ${card.sound}` : ''}
          {card.edited.length > 0 ? ` · edited: ${card.edited.join(', ')}` : ''}
        </p>

        <h4>What you said</h4>
        <ul className="stack">
          {card.answers.map((answer, j) => (
            <li key={answer.item} data-answer={answer.item}>
              <span className="small">
                {itemLabel(answer.item)}
                {answer.state === 'assumed' ? <strong data-testid="assumed"> (assumed)</strong> : null}
              </span>{' '}
              <Said untrusted={untrusted} path={`${at}.answers[${j}].value`} />
            </li>
          ))}
        </ul>
        {card.open_questions.length > 0 ? (
          <p className="small muted">Still open: {card.open_questions.map(itemLabel).join(', ')}</p>
        ) : null}
      </details>
    </li>
  );
}

export type CreatedRole = { slug: string; label: string | undefined };

export interface InterviewReviewProps {
  /** The receptionist that held the interview. */
  slug: string;
  name: string;
  /** Runs once the receptionists are there, with their short names and reviewed roles. */
  onCreated?(roles: CreatedRole[]): void;
}

export function InterviewReview({ slug, name, onCreated }: InterviewReviewProps) {
  const { client } = useServices();
  const [edits, setEdits] = useState<Record<string, IntakeEdit>>({});
  const [review, setReview] = useState<Review | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Each look is numbered; an answer is drawn only if it is the newest, so quick changes cannot put older ones back.
  const asked = useRef(0);

  const load = useCallback(async () => {
    setError(null);
    asked.current += 1;
    const number = asked.current;
    try {
      const list = tidy(edits);
      const res = await client.call('intake.review', { slug, name, ...(list.length > 0 ? { edits: list } : {}) });
      if (number !== asked.current) return;
      if (res.kind === 'done') setReview({ data: res.data, untrusted: res.untrusted });
    } catch (err) {
      if (number === asked.current) setError(refusal(err, 'The drafts could not be read.'));
    }
  }, [client, slug, name, edits]);

  useEffect(() => {
    void load();
  }, [load]);

  const change = (id: string) => (patch: Partial<IntakeEdit>) =>
    setEdits((all) => {
      const edit: IntakeEdit = { ...all[id], ...patch, id };
      for (const key of Object.keys(edit) as (keyof IntakeEdit)[]) if (edit[key] === undefined) delete edit[key];
      return { ...all, [id]: edit };
    });

  const created = (data: unknown) => {
    const roles = (data as Partial<OperationOutput<'intake.apply'>> | null)?.created ?? [];
    // By the name the person gave it, else its company; the short name is only for the terminal.
    const names = roles.map(({ id, slug }) => {
      const index = review?.data.receptionists.findIndex((one) => one.id === id) ?? -1;
      if (review === null || index < 0) return slug;
      const said = (field: string) => untrustedAt(review.untrusted, `receptionists[${index}].${field}`)?.text.trim();
      return said('assistant') || said('brand') || slug;
    });
    setOutcome({ kind: 'created', names });
    if (review) {
      onCreated?.(
        roles.map(({ id, slug }) => {
          const index = review.data.receptionists.findIndex((one) => one.id === id);
          const label = index < 0 ? undefined : untrustedAt(review.untrusted, `receptionists[${index}].label`)?.text;
          return { slug, label };
        }),
      );
    }
  };

  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      const list = tidy(edits);
      const res = await client.call('intake.apply', { slug, name, ...(list.length > 0 ? { edits: list } : {}) });
      if (res.kind === 'pending_approval') setOutcome({ kind: 'pending', id: res.approval.id });
      else created(res.data);
    } catch (err) {
      setError(refusal(err, 'Nothing was created.'));
    } finally {
      setBusy(false);
    }
  };

  // Made: the drafts are done with, and what comes next takes the page.
  if (outcome?.kind === 'created') {
    return (
      <StatusLine tone="ok">
        {outcome.names.length === 0
          ? 'Your receptionists are ready. Talk to each one next, then connect what it needs.'
          : outcome.names.length === 1
            ? `${outcome.names[0]} is ready. Talk to it next, then connect what it needs.`
            : `${inWords(outcome.names)} are ready. Talk to each one next, then connect what it needs.`}
      </StatusLine>
    );
  }
  if (review === null) return error ? <StatusLine tone="warn">{error}</StatusLine> : null;
  const data = review.data;
  return (
    <>
      {error ? <StatusLine tone="warn">{error}</StatusLine> : null}
      <h2>
        Receptionists <span className="muted">({data.receptionists.length})</span>
      </h2>
      <ul className="stack drafts">
        {data.receptionists.map((card, index) => (
          <CardForm
            key={`${name}-${card.id}`}
            card={chosen(card, edits[card.id])}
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
          <h2 className="then-connect-title">Then connect, in this order</h2>
          <ol aria-label="Connections" className="then-connect">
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
          <ApproveHere id={outcome.id} onApproved={created} onRefused={() => setOutcome(null)} />
        </div>
      ) : (
        <div className="stay-bar">
          <Button disabled={busy || data.receptionists.length === 0} onClick={() => void apply()}>
            Create {data.receptionists.length} receptionist{data.receptionists.length === 1 ? '' : 's'}
          </Button>
          <span className="small muted">It answers nobody outside until you switch that on.</span>
        </div>
      )}
    </>
  );
}
