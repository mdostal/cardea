// "Try it now" (PANT-3007): once the browser wizard has set up a receptionist, a short typed conversation with it
// to get the feel of how it sounds. Nothing happens unless the operator starts it. It runs `try.start`, `try.say`
// and `try.end` in the operator service: the receptionist's stored rules, model and knowledge with no memory, so
// nothing of a real caller is read or written and nothing of the conversation is stored.
//
// The receptionist's lines are model text: they come only from the envelope's `untrusted` part and are drawn as
// text through UntrustedText. A line about how it sounds ("fewer fillers") changes it for the rest of the try; the
// words saying so are Cardea's own. Keeping a change is `settings.set` on a protected key (D41): here it only
// creates a pending approval, which the person decides below (D110).
import { type FormEvent, useState } from 'react';
import { OperationError } from '../api/client';
import type { TryChange, Untrusted } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';

export const TRY_TITLE = 'Try it now';
export const TRY_NOTE =
  'You are the caller. Nothing is remembered or stored. Say "fewer fillers", "more casual" or "shorter answers" to change how it sounds.';

type Line =
  | { kind: 'you'; text: string }
  | { kind: 'receptionist'; text: string; truncated: boolean }
  | { kind: 'note'; text: string };

function failure(error: unknown): string {
  if (error instanceof OperationError) {
    if (error.code === 'forbidden') return 'This token cannot run a try; it needs the write scope.';
    return error.message;
  }
  return 'The receptionist could not be reached. Try again.';
}

/** The receptionist's lines of one answer, in order, from the untrusted part only. */
function said(untrusted: Untrusted, prefix: string): Line[] {
  const lines: Line[] = [];
  for (let index = 0; ; index += 1) {
    const entry = untrusted[`${prefix}[${index}]`];
    if (entry === undefined) return lines;
    lines.push({ kind: 'receptionist', text: entry.text, truncated: entry.truncated });
  }
}

function greeting(untrusted: Untrusted, path: string): Line[] {
  const entry = untrusted[path];
  return entry === undefined ? [] : [{ kind: 'receptionist', text: entry.text, truncated: entry.truncated }];
}

export interface TryItProps {
  slug: string;
  startLabel?: string;
  /** The assistant's name: when given, each reply is labelled with it instead of the generic tag (PANT-3411). */
  name?: string | undefined;
  /** Why the talk cannot start yet (e.g. the model key is missing): the start button is disabled and says so. */
  disabledReason?: string | undefined;
}

export function TryIt({ slug, startLabel = TRY_TITLE, name, disabledReason }: TryItProps) {
  const { client } = useServices();
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [suggested, setSuggested] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toKeep, setToKeep] = useState<TryChange[] | null>(null);
  const [waiting, setWaiting] = useState<string[]>([]);

  const add = (more: Line[]) => setLines((current) => [...current, ...more]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (caught) {
      setError(failure(caught));
    } finally {
      setBusy(false);
    }
  }

  const start = () =>
    run(async () => {
      const result = await client.call('try.start', { slug });
      if (result.kind !== 'done') return;
      setSessionId(result.data.session_id);
      setSuggested(result.data.suggested_line);
      setToKeep(null);
      setLines(greeting(result.untrusted, 'opening_line'));
    });

  const say = (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (sessionId === null || text === '') return;
    // Emptied now, not when the answer comes: what is typed while waiting stays.
    setDraft('');
    return run(async () => {
      const result = await client.call('try.say', { session_id: sessionId, text }).catch((caught) => {
        setDraft((now) => now || text);
        throw caught;
      });
      if (result.kind !== 'done') return;
      const { tuned, refused, ended } = result.data;
      add([{ kind: 'you', text }]);
      if (refused !== null) add([{ kind: 'note', text: `Not changed: ${refused}` }]);
      else if (tuned !== null) {
        add([
          ...tuned.words.map((words) => ({ kind: 'note' as const, text: `For this try: ${words}` })),
          ...greeting(result.untrusted, 'tuned.opening_line'),
        ]);
      } else {
        add(said(result.untrusted, 'replies'));
        if (ended) add([{ kind: 'note', text: 'The conversation ended; say something to start a new one.' }]);
      }
    });
  };

  const end = () =>
    run(async () => {
      if (sessionId === null) return;
      const result = await client.call('try.end', { session_id: sessionId });
      setSessionId(null);
      if (result.kind === 'done') setToKeep(result.data.to_keep);
    });

  const keep = () =>
    run(async () => {
      const ids: string[] = [];
      for (const change of toKeep ?? []) {
        const result = await client.call('settings.set', { slug, key: change.setting, value: change.value });
        if (result.kind === 'pending_approval') ids.push(result.approval.id);
      }
      setWaiting(ids);
      setToKeep(null);
    });

  return (
    <section className="card try-it" aria-labelledby="try-it-title">
      <h2 id="try-it-title">{TRY_TITLE}</h2>
      <p className="small">{TRY_NOTE}</p>
      {lines.length > 0 ? (
        <ol className="try-lines" aria-label="Conversation">
          {lines.map((line, index) => (
            // The lines only ever grow, so their place is their identity.
            // biome-ignore lint/suspicious/noArrayIndexKey: an append-only transcript
            <li key={index} data-kind={line.kind}>
              {line.kind === 'receptionist' ? (
                // Still a text node in the marked block; only the tag names who is talking.
                <UntrustedText
                  text={line.text}
                  source="assistant"
                  truncated={line.truncated}
                  {...(name ? { label: name } : {})}
                />
              ) : line.kind === 'you' ? (
                <span>You: {line.text}</span>
              ) : (
                <span className="muted">{line.text}</span>
              )}
            </li>
          ))}
        </ol>
      ) : null}
      {error ? <StatusLine tone="bad">{error}</StatusLine> : null}
      {sessionId === null ? (
        <div className="actions">
          <Button disabled={busy || disabledReason !== undefined} onClick={start}>
            {lines.length > 0 ? 'Try again' : startLabel}
          </Button>
          {disabledReason !== undefined ? <span className="small muted">{disabledReason}</span> : null}
        </div>
      ) : (
        <form className="talk-form" onSubmit={say}>
          <label htmlFor="try-text">What you say{suggested ? ` (try "${suggested}")` : ''}</label>
          <input
            id="try-text"
            className="field"
            type="text"
            autoComplete="off"
            maxLength={2000}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button type="submit" disabled={busy || !draft.trim()}>
            Say
          </Button>
          <Button variant="secondary" disabled={busy} onClick={end}>
            Finish
          </Button>
        </form>
      )}
      {toKeep !== null && toKeep.length > 0 ? (
        <div className="try-keep">
          <p>You tried: {toKeep.map((change) => `${change.setting} ${change.value}`).join(', ')}.</p>
          <Button disabled={busy} onClick={keep}>
            Keep it
          </Button>
        </div>
      ) : null}
      {toKeep !== null && toKeep.length === 0 ? <StatusLine tone="info">Finished. Nothing changed.</StatusLine> : null}
      {waiting.length > 0 ? (
        <>
          <StatusLine tone="warn">Waiting for approval</StatusLine>
          {waiting.map((id) => (
            <ApproveHere key={id} id={id} />
          ))}
        </>
      ) : null}
    </section>
  );
}
