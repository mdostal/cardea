// A call's notes like a meeting note taker (PANT-3308, s7-call-notes), in the order they are read (PANT-3659):
// a summary, the decisions with the words they came from, the action items with who owns each, the day each is
// due when one was named and a done mark the operator ticks (PANT-3658), then what was discussed under short
// topics. Every line is model-written from caller words, so it arrives under `untrusted` and is shown as text
// only; Copy puts the same lines on the clipboard as plain text. The operator's own notes from the call screen
// (s24-own-notes) sit next to them, marked "You", even when there are no notes by topic.
import { useEffect, useState } from 'react';
import { OperationError } from '../api/client';
import { type OperationOutput, type Untrusted, untrustedAt } from '../api/operations';
import { useServices } from '../app/services';
import { UntrustedCard, UntrustedText } from '../components/UntrustedText';
import { KINDS, notesAsText, ownerText, saidByText } from './notes-text';

type Result = { data: OperationOutput<'calls.notes'>; untrusted: Untrusted };

/** How often notes still being written are asked for again. */
const WAITING_MS = 5000;

export interface NotesCopy {
  /** The first line of what is copied, for example the meeting's time. */
  heading: string;
}

export function NotesPanel({
  slug,
  id,
  title = 'Notes',
  copy,
  meeting = false,
}: {
  slug: string;
  id: string;
  title?: string;
  /** Offers Copy: the notes as plain text, ticks as they are now, without a link to this install (PANT-3659). */
  copy?: NotesCopy;
  /** These are a meeting's notes: the others in it are not callers. */
  meeting?: boolean;
}) {
  const { client } = useServices();
  const [result, setResult] = useState<Result>();
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [ticking, setTicking] = useState<number | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const response = await client.call('calls.notes', { slug, id });
        if (!live || response.kind !== 'done') return;
        setResult(response);
        if (response.data.state === 'waiting') timer = setTimeout(load, WAITING_MS);
      } catch {
        // Older services and tokens without sensitive access have no notes.
      }
    }
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, slug, id]);
  const own = result?.data.own_notes ?? [];
  if (!result || (result.data.state === 'unavailable' && own.length === 0)) return null;
  const { data, untrusted } = result;
  const text = (path: string, label: string) => {
    const value = untrustedAt(untrusted, path);
    return value?.text ? <UntrustedText {...value} label={label} inline bare /> : null;
  };
  const saidBy = (path: string) => {
    const value = untrustedAt(untrusted, path);
    return value?.text ? (
      <UntrustedText {...value} text={saidByText(value.text, meeting)} label="Said by" inline bare />
    ) : null;
  };
  const topics = data.topics ?? [];
  const actions = data.actions ?? [];
  const decisions = data.decisions ?? [];
  const summary = text('summary', 'Summary');

  // Ticks one item, or clears its mark; the list shows what the service kept.
  async function tick(index: number, done: boolean) {
    setTicking(index);
    try {
      const response = await client.call('calls.items.tick', { slug, id, index, undo: !done });
      if (response.kind !== 'done' || !result) return;
      const { done: now, done_at } = response.data;
      const next = (data.actions ?? []).map((item) => (item.index === index ? { ...item, done: now, done_at } : item));
      setResult({ ...result, data: { ...data, actions: next } });
    } catch (err) {
      setSent(err instanceof OperationError && err.message ? err.message : 'The item could not be ticked.');
    } finally {
      setTicking(null);
    }
  }

  // Puts the notes on the clipboard as plain text; the page says whether that worked.
  async function copyNotes() {
    if (!copy || !result) return;
    const text = notesAsText(data, untrusted, { heading: copy.heading, origin: window.location.origin, meeting });
    try {
      if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
      await navigator.clipboard.writeText(text);
      setCopied('Copied as plain text.');
    } catch {
      setCopied('This browser did not allow copying. Select the notes and copy them instead.');
    }
  }

  // Sends the action items on through the dispatch webhook, where a pipeline can make tickets of them.
  async function send() {
    setSending(true);
    setSent(null);
    try {
      const response = await client.call('calls.actions.send', { slug, id });
      if (response.kind === 'done') {
        const { sent: count, to } = response.data;
        setSent(`Sent ${count} action ${count === 1 ? 'item' : 'items'} to ${to}.`);
      }
    } catch (err) {
      // The service's own message says what is missing, for example a dispatch webhook.
      setSent(err instanceof OperationError && err.message ? err.message : 'The action items could not be sent.');
    } finally {
      setSending(false);
    }
  }
  return (
    <section aria-label="Call notes" className="call-notes">
      <h2>{title}</h2>
      {data.state === 'waiting' ? <p>Writing notes. They appear here in a minute or two.</p> : null}
      {data.state === 'failed' ? <p>Notes could not be written. Check the model under Settings, Connections.</p> : null}
      {data.state === 'written' ? (
        <UntrustedCard mark="Written by the model from the call, shown as text">
          {summary ? (
            <>
              <h3>Summary</h3>
              <p data-summary="true">{summary}</p>
            </>
          ) : null}
          {decisions.length > 0 ? (
            <>
              <h3>Decisions</h3>
              <ul aria-label="Decisions">
                {decisions.map((_, d) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the notes are written once and never reordered.
                  <li key={d}>
                    {text(`decisions[${d}].text`, 'Decision')}
                    <blockquote className="small">
                      {text(`decisions[${d}].words`, 'Their words')}
                      {untrustedAt(untrusted, `decisions[${d}].said_by`)?.text ? (
                        <> ({saidBy(`decisions[${d}].said_by`)})</>
                      ) : null}
                    </blockquote>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {data.left_out ? <p className="small muted">{data.left_out}</p> : null}
          <h3>Action items</h3>
          {actions.length === 0 ? (
            <p>No action items were noted.</p>
          ) : (
            <ul aria-label="Action items">
              {actions.map((action, a) => (
                <li
                  // biome-ignore lint/suspicious/noArrayIndexKey: as above.
                  key={a}
                  data-owner={action.owner}
                  data-kind={action.kind ?? 'agreed'}
                  data-done={action.done ? 'true' : 'false'}
                >
                  {action.index === undefined ? null : (
                    <input
                      type="checkbox"
                      aria-label={`Done: item ${action.index + 1}`}
                      checked={action.done ?? false}
                      disabled={ticking !== null}
                      onChange={(event) => void tick(action.index as number, event.target.checked)}
                    />
                  )}{' '}
                  <span className="small">{KINDS[action.kind ?? 'agreed']}:</span>{' '}
                  {text(`actions[${a}].text`, 'Action item')}{' '}
                  <span className="small muted">
                    Owner:{' '}
                    {action.owner === 'someone'
                      ? text(`actions[${a}].owner_name`, 'Owner')
                      : ownerText(action.owner, meeting)}
                    {action.from === 'circleback' ? ' · found by Circleback only' : null}
                    {action.due ? <> · Due {action.due}</> : null}
                  </span>
                  {untrustedAt(untrusted, `actions[${a}].words`)?.text ? (
                    <blockquote className="small">
                      {text(`actions[${a}].words`, 'Their words')}
                      {untrustedAt(untrusted, `actions[${a}].said_by`)?.text ? (
                        <> ({saidBy(`actions[${a}].said_by`)})</>
                      ) : null}
                    </blockquote>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {actions.length > 0 ? (
            <p>
              <button type="button" className="btn btn-secondary" onClick={send} disabled={sending}>
                {sending ? 'Sending…' : 'Send to dispatch'}
              </button>{' '}
              {sent ? <span role="status">{sent}</span> : null}
            </p>
          ) : null}
          <h3>Topics</h3>
          {topics.length === 0 ? <p>No topics were noted.</p> : null}
          {topics.map((topic, t) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the notes are written once and never reordered.
            <div key={t}>
              <h4>{text(`topics[${t}].title`, 'Topic')}</h4>
              <ul>
                {topic.points.map((_, p) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: as above.
                  <li key={p}>{text(`topics[${t}].points[${p}].text`, 'Point')}</li>
                ))}
              </ul>
            </div>
          ))}
        </UntrustedCard>
      ) : null}
      {copy && data.state === 'written' ? (
        <p>
          <button type="button" className="btn btn-secondary" onClick={() => void copyNotes()}>
            Copy
          </button>{' '}
          <span role="status">{copied}</span>
        </p>
      ) : null}
      {own.length > 0 ? (
        <>
          <h3>Your notes</h3>
          <ul aria-label="Your notes" className="own-notes-list">
            {own.map((note, n) => (
              <li key={note.id} data-own-note={note.id} data-pinned={note.pinned ? 'true' : 'false'}>
                {note.pinned ? <span className="small">Pinned:</span> : null} {text(`own_notes[${n}].text`, 'You')}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
