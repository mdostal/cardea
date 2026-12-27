// A call's notes like a meeting note taker (PANT-3308, s7-call-notes): what was discussed under short
// topics, and the action items with who owns each. Every line is model-written from caller words, so it
// arrives under `untrusted` and is shown as text only. The operator's own notes from the call screen
// (s24-own-notes) sit next to them, marked "You", even when there are no notes by topic.
import { useEffect, useState } from 'react';
import { OperationError } from '../api/client';
import {
  type CallNotesKind,
  type CallNotesOwner,
  type OperationOutput,
  type Untrusted,
  untrustedAt,
} from '../api/operations';
import { useServices } from '../app/services';
import { UntrustedCard, UntrustedText } from '../components/UntrustedText';

type Result = { data: OperationOutput<'calls.notes'>; untrusted: Untrusted };

const OWNERS: Record<Exclude<CallNotesOwner, 'someone'>, string> = {
  operator: 'You',
  caller: 'Caller',
  receptionist: 'Receptionist',
  unassigned: 'Nobody yet',
};

const KINDS: Record<CallNotesKind, string> = { request: 'Asked for', complaint: 'Complaint', agreed: 'Agreed' };

export function NotesPanel({ slug, id, title = 'Notes' }: { slug: string; id: string; title?: string }) {
  const { client } = useServices();
  const [result, setResult] = useState<Result>();
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const response = await client.call('calls.notes', { slug, id });
        if (!live || response.kind !== 'done') return;
        setResult(response);
        if (response.data.state === 'waiting') timer = setTimeout(load, 60000);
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
  const topics = data.topics ?? [];
  const actions = data.actions ?? [];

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
          {topics.length === 0 ? <p>No topics were noted.</p> : null}
          {topics.map((topic, t) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the notes are written once and never reordered.
            <div key={t}>
              <h3>{text(`topics[${t}].title`, 'Topic')}</h3>
              <ul>
                {topic.points.map((_, p) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: as above.
                  <li key={p}>{text(`topics[${t}].points[${p}].text`, 'Point')}</li>
                ))}
              </ul>
            </div>
          ))}
          <h3>Action items</h3>
          {actions.length === 0 ? (
            <p>No action items were noted.</p>
          ) : (
            <ul aria-label="Action items">
              {actions.map((action, a) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: as above.
                <li key={a} data-owner={action.owner} data-kind={action.kind ?? 'agreed'}>
                  <span className="small">{KINDS[action.kind ?? 'agreed']}:</span>{' '}
                  {text(`actions[${a}].text`, 'Action item')}{' '}
                  <span className="small muted">
                    Owner:{' '}
                    {action.owner === 'someone' ? text(`actions[${a}].owner_name`, 'Owner') : OWNERS[action.owner]}
                    {action.from === 'circleback' ? ' · found by Circleback only' : null}
                  </span>
                  {untrustedAt(untrusted, `actions[${a}].words`)?.text ? (
                    <blockquote className="small">
                      {text(`actions[${a}].words`, 'Their words')}
                      {untrustedAt(untrusted, `actions[${a}].said_by`)?.text ? (
                        <> ({text(`actions[${a}].said_by`, 'Said by')})</>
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
        </UntrustedCard>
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
