// "Talk it through" (PANT-3461): set up by having a conversation, by voice or by typing. The install holds its own
// setup interview with a helper receptionist it makes for that (`setup.talk.start`); the notes fill in beside the
// talk, and at the end the same page shows what was drafted, to change, create and approve. Nothing is made before
// that. The talk can be left and gone on with later: everything said is kept in the interview.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'wouter';
import { OperationError } from '../api/client';
import { type IntakeSoFar, type OperationOutput, type Untrusted, untrustedAt } from '../api/operations';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { Mark } from '../components/Mark';
import { StatusLine } from '../components/StatusLine';
import { UntrustedCard, UntrustedText } from '../components/UntrustedText';
import { customizeRolePath } from '../customize/paths';
import { AnsweringHere } from '../screens/Answering';
import { connectHref } from '../screens/connect-next';
import { TalkWith } from '../screens/Talk';
import { NamedCallCard } from '../talk/CallCard';
import { Working } from '../talk/Listening';
import { type CreatedRole, InterviewReview } from './InterviewReview';
import { itemLabel } from './interview-items';
import { ModelKeyForm } from './ModelKeyForm';
import { MODEL_TITLE } from './ModelKeyStep';
import { SetupFollowUp } from './SetupFollowUp';

export { TALK_SETUP_PATH } from './paths';
/** How often the notes are read again while the talk goes on. */
export const NOTES_EVERY_MS = 4000;

type Talk = OperationOutput<'setup.talk.start'>;

const failure = (error: unknown): string =>
  error instanceof OperationError ? error.message : 'Cardea could not be reached. Try again.';

interface Noted {
  data: IntakeSoFar;
  untrusted: Untrusted;
}

function useNotes(talk: Talk | null, round: number): Noted | null {
  const { client } = useServices();
  const [notes, setNotes] = useState<Noted | null>(null);
  const slug = talk?.slug;
  const name = talk?.interview;
  const ready = talk?.needs_model === false;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` reads the notes again when a talk ended
  useEffect(() => {
    setNotes(null);
    if (!ready || slug === undefined || name === undefined) return;
    let live = true;
    const look = () =>
      client.call('intake.show', { slug, name }).then(
        (res) => live && res.kind === 'done' && setNotes({ data: res.data, untrusted: res.untrusted }),
        // Not started yet, or not reachable: the page says nothing about notes.
        () => undefined,
      );
    void look();
    const timer = setInterval(() => void look(), NOTES_EVERY_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client, slug, name, ready, round]);
  return notes;
}

/** One note: its words as a button that opens them for typing over, without stopping the talk. */
function Note({
  label,
  value,
  save,
}: {
  label: string;
  value: { text: string; truncated: boolean };
  save(text: string): Promise<void>;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const shown = saved ?? value.text;
  // Once the notes say something new, that is what is shown.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a changed note ends the saved words
  useEffect(() => setSaved(null), [value.text]);
  useEffect(() => {
    if (open) box.current?.focus();
  }, [open]);
  const close = () => {
    setOpen(false);
    setError(null);
    requestAnimationFrame(() => opener.current?.focus());
  };
  const keep = async () => {
    const text = box.current?.value.trim() ?? '';
    if (text === '' || text === shown) return close();
    setBusy(true);
    try {
      await save(text);
      setSaved(text);
      close();
    } catch (caught) {
      setError(failure(caught));
    } finally {
      setBusy(false);
    }
  };
  if (!open) {
    return (
      <button ref={opener} type="button" className="note-words" onClick={() => setOpen(true)}>
        <UntrustedText text={shown} source="party" truncated={value.truncated} said="" bare />
        <span className="note-pen">
          Edit<span className="visually-hidden"> {label}</span>
        </span>
      </button>
    );
  }
  return (
    <div className="stack">
      <label className="visually-hidden" htmlFor={id}>
        {label}
      </label>
      <textarea
        id={id}
        ref={box}
        className="field"
        rows={Math.min(6, Math.ceil(shown.length / 40) + 1)}
        maxLength={1000}
        defaultValue={value.truncated ? '' : shown}
        placeholder={value.truncated ? 'Type the whole note again' : undefined}
        onKeyDown={(event) => {
          if (event.key === 'Escape') close();
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            void keep();
          }
        }}
      />
      {error ? <StatusLine tone="bad">{error}</StatusLine> : null}
      <div className="actions">
        <Button disabled={busy} onClick={() => void keep()}>
          Save
        </Button>
        <Button variant="secondary" disabled={busy} onClick={close}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** The notes so far: each answer beside what it answers, the guessed ones marked, every one open to correction. */
function Notes({ notes, talk }: { notes: Noted | null; talk: Talk }) {
  const { client } = useServices();
  const rows =
    notes === null
      ? []
      : [
          ...notes.data.answers.map((one, i) => ({ ...one, about: undefined, at: `answers[${i}].value` })),
          ...notes.data.drafts.flatMap((draft, j) =>
            draft.answers.map((one, i) => ({ ...one, about: draft.id, at: `drafts[${j}].answers[${i}].value` })),
          ),
        ];
  return (
    <section className="card" aria-labelledby="talk-notes">
      <h2 id="talk-notes">Notes so far</h2>
      {rows.length === 0 ? (
        <p className="small muted">What you say fills in here. You can change all of it before anything is made.</p>
      ) : (
        <>
          <p className="small">
            Something spelled wrong? Click it and type. The talk just goes on, and a name you correct is corrected
            everywhere.
          </p>
          <UntrustedCard mark="From your words">
            <dl className="talk-notes">
              {rows.map(({ item, state, at, about }) => {
                const value = notes === null ? undefined : untrustedAt(notes.untrusted, at);
                const label = itemLabel(item);
                return value === undefined ? null : (
                  <div key={`${about ?? ''}.${item}`} data-note={item}>
                    <dt className="small muted">
                      {label}
                      {state === 'assumed' ? ' (a guess)' : ''}
                    </dt>
                    <dd>
                      <Note
                        label={label}
                        value={value}
                        save={async (text) => {
                          await client.call('intake.note', {
                            slug: talk.slug,
                            name: talk.interview,
                            item,
                            ...(about === undefined ? {} : { about }),
                            value: text,
                          });
                        }}
                      />
                    </dd>
                  </div>
                );
              })}
            </dl>
          </UntrustedCard>
        </>
      )}
    </section>
  );
}

export function TalkSetup() {
  const { client } = useServices();
  const { select } = useSelection();
  const [talk, setTalk] = useState<Talk | null>(null);
  const [round, setRound] = useState(0);
  const [reading, setReading] = useState(false);
  const [made, setMade] = useState<CreatedRole[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const start = useCallback(
    async (fresh = false) => {
      setError(null);
      try {
        const res = await client.call('setup.talk.start', fresh ? { fresh } : {});
        if (res.kind !== 'done') return;
        setTalk(res.data);
        setReading(res.data.finished);
        if (fresh) setMade(null);
      } catch (caught) {
        setError(failure(caught));
      }
    },
    [client],
  );
  useEffect(() => {
    void start();
  }, [start]);

  const notes = useNotes(talk, round);
  const noted = (notes?.data.drafts.length ?? 0) > 0;
  const ended = () => {
    setRound((now) => now + 1);
    void start();
  };

  if (talk === null) {
    return error ? <StatusLine tone="bad">{error}</StatusLine> : <Working>Getting ready...</Working>;
  }
  return (
    <section aria-labelledby="talk-setup-title">
      <h1 id="talk-setup-title" className={made === null ? undefined : 'setup-done'}>
        {made === null ? null : (
          <span aria-hidden="true">
            <Mark />
          </span>
        )}
        {made !== null
          ? made.length === 1
            ? 'Your receptionist is ready'
            : 'Your receptionists are ready'
          : reading
            ? 'Here is what I understood'
            : 'Talk it through'}
      </h1>
      {error ? <StatusLine tone="bad">{error}</StatusLine> : null}
      {talk.needs_model ? (
        <section className="card" aria-labelledby="talk-model-title">
          <h2 id="talk-model-title">{MODEL_TITLE}</h2>
          <p>Pick a model and paste its key. With a Google key you can talk by voice right away.</p>
          <ModelKeyForm onReady={() => void start()} />
        </section>
      ) : reading ? (
        <>
          {made === null ? (
            <p>
              Read it through, change what you like, then create it. It answers nobody outside until you switch that on.
            </p>
          ) : null}
          <InterviewReview
            key={talk.interview}
            slug={talk.slug}
            name={talk.interview}
            onCreated={(roles) => {
              setMade(roles);
              if (roles[0]) select(roles[0].slug);
            }}
          />
          {made === null ? (
            <div className="actions">
              {talk.finished ? null : (
                <Button variant="secondary" onClick={() => setReading(false)}>
                  Go on talking
                </Button>
              )}
              <Button variant="secondary" onClick={() => void start(true)}>
                Start a new talk
              </Button>
            </div>
          ) : (
            <>
              {/* Each assistant made is somebody to call right here (PANT-3518). */}
              <section className="call-cards" aria-label="Call your assistants">
                {made.map((one) => (
                  <NamedCallCard key={one.slug} slug={one.slug} does={one.label} />
                ))}
              </section>
              {made.map((one) => (
                <AnsweringHere key={one.slug} slug={one.slug} named={made.length > 1 ? one.label : undefined} />
              ))}
              <section className="card" aria-labelledby="made-next">
                <h2 id="made-next">Next</h2>
                <div className="row">
                  <Link href={connectHref('integrations')} className="btn btn-secondary">
                    Connect your calendar
                  </Link>
                  <Link href={connectHref('phone')} className="btn btn-secondary">
                    Get a phone number
                  </Link>
                  {made[0] ? (
                    <Link href={customizeRolePath(made[0].slug, 'words')} className="btn btn-quiet">
                      Voice and first words
                    </Link>
                  ) : null}
                </div>
                <p className="small muted">
                  Cal.com, Calendly or Google for the calendar. <Link href="/home">Home</Link> keeps the list of what is
                  left.
                </p>
              </section>
              {made[0] ? (
                <HelperChoice created={made[0].slug} slugs={made.map((one) => one.slug)} interview={talk.interview} />
              ) : null}
            </>
          )}
        </>
      ) : (
        <>
          <p>
            About fifteen minutes. Say what your work is and what you want; it asks for the rest and suggests what
            usually works. Stop when you like and go on later.
            {talk.resumed ? ' You have a talk open: it goes on where you stopped.' : ''}
          </p>
          <div className="setup-chat">
            <div className="setup-talk">
              <TalkWith key={talk.interview} slug={talk.slug} interview={talk.interview} onEnded={ended} />
              {noted ? (
                <p className="actions">
                  <Button variant="secondary" onClick={() => setReading(true)}>
                    That is enough, show me the draft
                  </Button>
                </p>
              ) : null}
            </div>
            <Notes notes={notes} talk={talk} />
          </div>
        </>
      )}
    </section>
  );
}

function HelperChoice({ created, slugs, interview }: { created: string; slugs: string[]; interview: string }) {
  const { person } = useServices();
  const [remove, setRemove] = useState(false);
  const [state, setState] = useState<'ready' | 'busy' | 'removed' | 'failed'>('ready');
  async function confirmRemoval() {
    if (!remove || state === 'busy') return;
    setState('busy');
    try {
      await person.removeSetupHelper(created, interview);
      setState('removed');
    } catch {
      setState('failed');
    }
  }
  if (state === 'removed')
    return <StatusLine tone="ok">Setup helper removed. Your receptionists are unchanged.</StatusLine>;
  return (
    <>
      <fieldset className="card stack" disabled={state === 'busy'}>
        <legend>Keep the setup helper?</legend>
        <label>
          <input type="radio" name="helper" checked={!remove} onChange={() => setRemove(false)} /> Keep it for follow-up
          talks
        </label>
        <label>
          <input type="radio" name="helper" checked={remove} onChange={() => setRemove(true)} /> Remove it
        </label>
        {remove ? (
          <>
            <p>
              This deletes the helper and its interviews. Your receptionists stay as they are. Any booked follow-up
              stays on the calendar, but the helper cannot join it.
            </p>
            <Button onClick={() => void confirmRemoval()}>Remove setup helper</Button>
          </>
        ) : null}
        {state === 'failed' ? (
          <StatusLine tone="warn">Removal could not be confirmed. Check the helper before trying again.</StatusLine>
        ) : null}
      </fieldset>
      {!remove ? slugs.map((slug) => <SetupFollowUp key={slug} slug={slug} />) : null}
    </>
  );
}
