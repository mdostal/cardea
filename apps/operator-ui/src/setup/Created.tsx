// What Create made (PANT-3394), part by part, exactly as the operations report it: made, waiting for the person with
// Approve beside it, or not made yet. Below it, a short test talk with what is there.

import { useState } from 'react';
import { Link } from 'wouter';
import { ApproveHere } from '../app/ApproveHere';
import { useSelection } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { RULES_PATH } from '../screens/YourRules';
import { TryIt } from '../wizard/TryIt';
import { KIND_LABELS } from './Plan';
import type { ChatView } from './view';

type Made = ChatView['made'][number];

export interface CreatedProps {
  chat: ChatView;
  busy: boolean;
  onFinish(): void;
  /** A waiting part was approved or turned down here. */
  onDecided(): void;
}

/** The id in `cardea approve <id>`. */
export const approvalId = (command: string) => command.split(' ').at(-1) ?? '';

export function Created({ chat, busy, onFinish, onDecided }: CreatedProps) {
  const [talkTo, setTalkTo] = useState<string | null>(null);
  const { select } = useSelection();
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
                  approval
                </StatusLine>
                {one.approve ? (
                  <ApproveHere
                    id={approvalId(one.approve)}
                    label={label(one)}
                    onApproved={onDecided}
                    onRefused={onDecided}
                  />
                ) : null}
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
      {left || waiting ? null : (
        // The end of the setup leads on: the calendar, the phone line and the switch are on Home (PANT-3425).
        <p className="created-next">
          <Link href="/home" className="btn btn-primary">
            Next: connect your calendar
          </Link>{' '}
          <span className="small muted">Home lists what is left, one step at a time.</span>{' '}
          {/* Who gets through, sellers, partners and how things reach you, on one screen (PANT-3530). */}
          <Link href={RULES_PATH} onClick={() => slug !== null && select(slug)}>
            Your rules
          </Link>{' '}
          <span className="small muted">Who gets through, what sellers hear and how calls reach you.</span>
        </p>
      )}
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
