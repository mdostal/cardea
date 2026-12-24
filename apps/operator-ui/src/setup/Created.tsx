// What Create made (PANT-3394), part by part, exactly as the operations report it: made, waiting for a person at the
// terminal with the command that lets it through, or not made yet. Below it, a short test talk with what is there.
import { useState } from 'react';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { TryIt } from '../wizard/TryIt';
import { KIND_LABELS } from './Plan';
import type { ChatView } from './view';

type Made = ChatView['made'][number];

export function Created({ chat, busy, onFinish }: { chat: ChatView; busy: boolean; onFinish(): void }) {
  const [talkTo, setTalkTo] = useState<string | null>(null);
  const role = (id: string) => chat.roles.find((one) => one.id === id);
  const nameOf = (id: string | undefined) =>
    chat.assistants.find((one) => one.id === id)?.name?.text ?? 'your assistant';
  const label = (one: Made): string => {
    if (one.what === 'assistant') return nameOf(one.id);
    const kind = role(one.id)?.kind;
    return `${kind ? KIND_LABELS[kind] : 'A job'}, with ${nameOf(role(one.id)?.assistants[0])}`;
  };
  const talks = chat.made.filter((one) => one.what === 'role' && (one.state === 'made' || one.state === 'partly'));
  const slug = talks.some((one) => one.slug === talkTo) ? talkTo : (talks[0]?.slug ?? null);
  const current = talks.find((one) => one.slug === slug);
  const waiting = chat.made.some((one) => one.state === 'waiting');
  const left = chat.made.some((one) => one.state === 'partly' || one.state === 'not_made');
  return (
    <section className="card" aria-labelledby="created-title">
      <h2 id="created-title">{chat.state === 'done' ? 'Your setup is ready' : 'Where it stands'}</h2>
      <ul className="plan-parts" aria-label="What was made">
        {chat.made.map((one) => (
          <li key={one.id} data-made={one.state}>
            {one.state === 'waiting' ? (
              <>
                <StatusLine tone="warn" still>
                  {one.what === 'assistant' ? `${label(one)}, how it comes across` : label(one)}: waits for your
                  approval. Type this in a terminal:
                </StatusLine>
                {one.approve ? <code>{one.approve}</code> : null}
              </>
            ) : (
              <StatusLine tone={one.state === 'made' ? 'ok' : 'info'} still>
                {label(one)}: {one.state === 'made' ? 'made' : one.state === 'partly' ? 'partly made' : 'not made yet'}
              </StatusLine>
            )}
          </li>
        ))}
      </ul>
      {left && !waiting ? (
        <Button disabled={busy} onClick={onFinish}>
          Make what is left
        </Button>
      ) : null}
      <p className="small muted">Nobody outside gets an answer until you switch answering on under Settings.</p>
      {talks.length > 1 ? (
        <label>
          <span className="small">Talk to </span>
          <select className="field" value={slug ?? ''} onChange={(event) => setTalkTo(event.target.value)}>
            {talks.map((one) => (
              <option key={one.slug} value={one.slug}>
                {label(one)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {slug !== null && current ? (
        <TryIt key={slug} slug={slug} startLabel={`Talk to ${nameOf(role(current.id)?.assistants[0])}`} />
      ) : null}
    </section>
  );
}
