// "Talk it through" (PANT-3461): set up by having a conversation, by voice or by typing. The install holds its own
// setup interview with a helper receptionist it makes for that (`setup.talk.start`); the notes fill in beside the
// talk, and at the end the same page shows what was drafted, to change, create and approve. Nothing is made before
// that. The talk can be left and gone on with later: everything said is kept in the interview.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'wouter';
import { OperationError } from '../api/client';
import { type IntakeSoFar, type OperationOutput, type Untrusted, untrustedAt } from '../api/operations';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { UntrustedCard, UntrustedText } from '../components/UntrustedText';
import { TalkWith } from '../screens/Talk';
import { NamedCallCard } from '../talk/CallCard';
import { type CreatedRole, InterviewReview } from './InterviewReview';
import { itemLabel } from './interview-items';
import { ModelKeyForm } from './ModelKeyForm';
import { MODEL_TITLE } from './ModelKeyStep';
import { SetupFollowUp } from './SetupFollowUp';

export const TALK_SETUP_PATH = '/start/talk';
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

/** The notes so far: each answer beside what it answers, the guessed ones marked. */
function Notes({ notes }: { notes: Noted | null }) {
  const rows =
    notes === null
      ? []
      : [
          ...notes.data.answers.map((one, i) => ({ ...one, at: `answers[${i}].value` })),
          ...notes.data.drafts.flatMap((draft, j) =>
            draft.answers.map((one, i) => ({ ...one, at: `drafts[${j}].answers[${i}].value` })),
          ),
        ];
  return (
    <section className="card" aria-labelledby="talk-notes">
      <h2 id="talk-notes">Notes so far</h2>
      {rows.length === 0 ? (
        <p className="small muted">What you say fills in here. You can change all of it before anything is made.</p>
      ) : (
        <UntrustedCard mark="From your words">
          <dl className="talk-notes">
            {rows.map(({ item, state, at }) => {
              const value = notes === null ? undefined : untrustedAt(notes.untrusted, at);
              return value === undefined ? null : (
                <div key={at} data-note={item}>
                  <dt className="small muted">
                    {itemLabel(item)}
                    {state === 'assumed' ? ' (a guess)' : ''}
                  </dt>
                  <dd>
                    <UntrustedText text={value.text} source="party" truncated={value.truncated} bare />
                  </dd>
                </div>
              );
            })}
          </dl>
        </UntrustedCard>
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
    return error ? <StatusLine tone="bad">{error}</StatusLine> : <p className="muted">Getting ready...</p>;
  }
  return (
    <section aria-labelledby="talk-setup-title">
      <h1 id="talk-setup-title">{reading ? 'Here is what I understood' : 'Talk it through'}</h1>
      {error ? <StatusLine tone="bad">{error}</StatusLine> : null}
      {talk.needs_model ? (
        <section className="card" aria-labelledby="talk-model-title">
          <h2 id="talk-model-title">{MODEL_TITLE}</h2>
          <p>
            Pick a model and paste its key. You make the key on that company's own site. With a Google key you can talk
            by voice right away.
          </p>
          <ModelKeyForm onReady={() => void start()} />
        </section>
      ) : reading ? (
        <>
          <p>
            Read it through, change what you like, then create it. It answers nobody outside until you switch that on.
          </p>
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
              <p className="created-next">
                <Link href="/home">Connect your calendar and a phone number</Link>
              </p>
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
            <Notes notes={notes} />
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
