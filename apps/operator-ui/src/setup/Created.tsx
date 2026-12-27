// What Create made (PANT-3394), part by part, exactly as the operations report it: made, waiting for the person with
// Approve beside it, or not made yet. Below it, each assistant that can take a call is somebody you call (PANT-3518):
// its name, its look, what it does and a large "Call Emily" that starts a voice conversation right there.

import { Link } from 'wouter';
import { ApproveHere } from '../app/ApproveHere';
import { useSelection } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { customizeRolePath } from '../customize/paths';
import { connectHref } from '../screens/connect-next';
import { ApartList } from '../screens/WhatItDoes';
import { RULES_PATH } from '../screens/YourRules';
import { CallCard } from '../talk/CallCard';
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
  const does = (id: string): string | undefined => {
    const one = role(id);
    return one?.job?.text || (one?.kind ? KIND_LABELS[one.kind] : undefined);
  };
  const slug = talks.find((one) => one.slug)?.slug;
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
      {chat.state === 'done' ? <ApartList /> : null}
      {left && !waiting ? (
        <Button disabled={busy} onClick={onFinish}>
          Make what is left
        </Button>
      ) : null}
      <p className="small muted">Nobody outside gets an answer until you switch answering on under Settings.</p>
      {left || waiting ? null : (
        // The end of the setup leads on: the calendar, the phone line and the switch are on Home (PANT-3425).
        <p className="created-next">
          <Link href={connectHref('integrations')} className="btn btn-primary" onClick={() => slug && select(slug)}>
            Next: connect your calendar
          </Link>{' '}
          <span className="small muted">
            Cal.com, Calendly or Google. <Link href="/home">Home</Link> lists what is left after that.
          </span>{' '}
          {slug ? (
            <>
              <Link href={customizeRolePath(slug, 'words')}>Voice and first words</Link>{' '}
              <span className="small muted">How it sounds, and what it says when it answers.</span>{' '}
            </>
          ) : null}
          {/* Who gets through, sellers, partners and how things reach you, on one screen (PANT-3530). */}
          <Link href={RULES_PATH} onClick={() => slug && select(slug)}>
            Your rules
          </Link>{' '}
          <span className="small muted">Who gets through, what sellers hear and how calls reach you.</span>
        </p>
      )}
      {talks.length > 0 ? (
        <section className="call-cards" aria-label="Call your assistants">
          {talks.map((one) =>
            one.slug ? (
              <CallCard
                key={one.slug}
                slug={one.slug}
                name={nameOf(role(one.id)?.assistants[0])}
                does={does(one.id)}
                company={chat.company?.text}
              />
            ) : null,
          )}
        </section>
      ) : null}
    </section>
  );
}
