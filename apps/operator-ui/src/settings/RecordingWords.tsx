// How callers are told that a call is recorded (PANT-4294): short, as part of the greeting, in a full sentence, or in
// the operator's own words. Under each choice stands exactly what a caller hears: `settings.recording` puts the stored
// greeting through the code that answers a call, so nothing here words it again. `recording.wording` is protected
// (D41), like whether calls are recorded at all.
import { useCallback, useEffect, useId, useState } from 'react';
import { type CallResult, type Confirm, OperationError, type PendingApproval } from '../api/client';
import type { Operations } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';
import { WAITING } from '../wizard/Review';

type Words = Operations['settings.recording']['output'];
type Kind = Words['wording'];

const CHOICES: readonly { kind: Kind; label: string }[] = [
  { kind: 'short', label: 'Short, as part of the greeting' },
  { kind: 'long', label: 'A full sentence first' },
  { kind: 'own', label: 'In my own words' },
];
const MAX = 300;
/** How long typing rests before the own sentence is tried. */
const TRY_AFTER_MS = 500;
const kindOf = (wording: string): Kind => (wording === 'short' || wording === 'long' ? wording : 'own');

type Saved = { kind: 'idle' } | { kind: 'pending'; approval: PendingApproval } | { kind: 'failed'; message: string };

export function RecordingWords({
  slug,
  stored,
  set,
  changed,
}: {
  slug: string;
  /** `short`, `long`, or the own sentence. */
  stored: string;
  set(key: string, value: string, confirm: Confirm): Promise<CallResult<unknown>>;
  changed(): void;
}) {
  const { client } = useServices();
  const [kind, setKind] = useState<Kind>(kindOf(stored));
  const [own, setOwn] = useState(kindOf(stored) === 'own' ? stored : '');
  const [heard, setHeard] = useState<Partial<Record<Kind, Words | string>>>({});
  const [saved, setSaved] = useState<Saved>({ kind: 'idle' });
  const name = useId();
  const text = own.trim();
  const wording = kind === 'own' ? text : kind;

  const hear = useCallback(
    (one: Kind, tried: string, live: () => boolean) => {
      const show = (words: Words | string) => {
        if (live()) setHeard((all) => ({ ...all, [one]: words }));
      };
      client.call('settings.recording', { slug, wording: tried }).then(
        (result) => {
          if (result.kind === 'done') show(result.data);
        },
        (error: unknown) =>
          show(error instanceof OperationError ? error.message : 'What callers hear could not be shown. Try again.'),
      );
    },
    [client, slug],
  );
  useEffect(() => {
    let on = true;
    for (const one of ['short', 'long'] as const) hear(one, one, () => on);
    return () => {
      on = false;
    };
  }, [hear]);
  useEffect(() => {
    let on = true;
    setHeard(({ own: _before, ...rest }) => rest);
    if (text === '') return;
    const timer = setTimeout(() => hear('own', text, () => on), TRY_AFTER_MS);
    return () => {
      on = false;
      clearTimeout(timer);
    };
  }, [hear, text]);

  const save = async (confirm: Confirm) => {
    try {
      const result = await set('recording.wording', wording, confirm);
      setSaved(result.kind === 'pending_approval' ? { kind: 'pending', approval: result.approval } : { kind: 'idle' });
    } catch (error) {
      setSaved({ kind: 'failed', message: error instanceof OperationError ? error.message : 'Not saved; try again.' });
    }
  };
  const tried = heard[kind];
  // An own sentence can be asked for once it has been tried and the words are on the page.
  const ready = wording !== stored && typeof tried === 'object';

  return (
    <section className="card settings-group" aria-label="How callers are told" data-group="recording-words">
      <h2>How callers are told</h2>
      <p className="small muted">
        Every recorded call starts with this, before anything is asked. A caller can always say “stop recording”.
      </p>
      <fieldset className="choices">
        <legend className="visually-hidden">How callers are told</legend>
        {CHOICES.map((choice) => (
          <div key={choice.kind}>
            <label className="choice">
              <input
                type="radio"
                name={name}
                checked={kind === choice.kind}
                onChange={() => {
                  setKind(choice.kind);
                  setSaved({ kind: 'idle' });
                }}
              />
              <span>
                <strong>{choice.label}</strong>
                {kindOf(stored) === choice.kind ? <span className="small muted"> Now</span> : null}
                {choice.kind === 'own' ? null : <Heard words={heard[choice.kind]} />}
              </span>
            </label>
          </div>
        ))}
      </fieldset>
      {kind === 'own' ? (
        <>
          <label className="lbl">
            Your sentence
            <textarea
              className="field"
              rows={2}
              maxLength={MAX}
              value={own}
              onChange={(event) => {
                setOwn(event.target.value.replace(/\s*\n\s*/g, ' '));
                setSaved({ kind: 'idle' });
              }}
            />
          </label>
          <div aria-live="polite">
            <Heard words={heard.own} />
            {typeof heard.own === 'object' && heard.own.long_added ? (
              <StatusLine tone="warn">
                Cardea cannot tell that your sentence says plainly, in English, that the call is recorded. So the full
                sentence is said before it.
              </StatusLine>
            ) : null}
          </div>
        </>
      ) : null}
      {ready ? <ConfirmButton label="Ask for approval" run={save} /> : null}
      {saved.kind === 'failed' ? <StatusLine tone="bad">{saved.message}</StatusLine> : null}
      {saved.kind === 'pending' ? (
        <div className="pending-approval" data-approval={saved.approval.id}>
          <StatusLine tone="warn">{WAITING}. Nothing changed yet.</StatusLine>
          <ApproveHere id={saved.approval.id} onApproved={changed} />
        </div>
      ) : null}
    </section>
  );
}

/** What a caller hears, or why it cannot be shown. */
function Heard({ words }: { words: Words | string | undefined }) {
  if (words === undefined) return null;
  if (typeof words === 'string') return <span className="small muted recording-heard">{words}</span>;
  const more = words.greetings - words.first_words.length;
  return (
    <span className="small muted recording-heard">
      {words.first_words.map((line) => (
        <span key={line}>“{line}”</span>
      ))}
      {more > 0 ? <span>And {more} more, one for each greeting.</span> : null}
    </span>
  );
}
