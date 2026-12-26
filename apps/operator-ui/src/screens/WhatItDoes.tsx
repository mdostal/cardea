// What sets Cardea apart, in one glance (PANT-3534): it remembers callers, answers from what you checked, sits in your
// meetings, follows your rules, is run by you, and your own AI can work with it. The first screen after setup lists
// the six (`ApartList`); Home shows each with how it stands and one next step (`WhatItDoes`). Only counts and states
// are shown here, never a caller's words.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { type Connections, useConnections } from '../app/connections';
import { useServices } from '../app/services';
import { teachCommand } from './NextSteps';
import { reconfigurePath, SETTINGS_PATH } from './Settings';
import { AI_PATH, lastUseWords, useAiLastUse } from './WithYourAi';

/** The six, in plain words: the same everywhere they are listed. */
export const APART: readonly { title: string; about: string }[] = [
  { title: 'Remembers callers', about: 'It knows who called before and what about.' },
  { title: 'Answers from what you checked', about: 'It answers from what you taught it, once you checked it.' },
  { title: 'Sits in your meetings', about: 'It joins the meetings it is invited to and takes notes.' },
  { title: 'Follows your rules', about: 'You decide who gets through, what it books and what sellers hear.' },
  { title: 'Run by you', about: 'It runs where you put it, and important changes wait for your yes.' },
  { title: 'Works with your AI', about: 'Claude or another assistant can work with it over MCP or the API.' },
];

/** The six as a short list, for the first screen after setup. */
export function ApartList() {
  return (
    <section className="apart" aria-labelledby="apart-title">
      <h3 id="apart-title">What it does for you</h3>
      <ul>
        {APART.map((one) => (
          <li key={one.title}>
            <strong>{one.title}</strong>: {one.about}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** How many people it remembers; null when it cannot be read here. */
function usePeople(slug: string): number | null {
  const { client } = useServices();
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    client.call('contacts.list', { slug, limit: 1 }).then(
      (result) => live && result.kind === 'done' && setCount(result.data.total),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, slug]);
  return count;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function rulesWords(connections: Connections): string {
  const mode = connections.setting('booking.mode');
  const booking =
    mode === 'book'
      ? 'books on its own within your limits'
      : mode === 'off'
        ? 'books nothing'
        : 'asks you before it books';
  const offer = connections.setting('sellers.standing_offer');
  return offer !== undefined && offer !== 'none'
    ? `Your rules: ${booking}, sellers hear your standing offer`
    : `Your rules: ${booking}`;
}

interface Row {
  title: string;
  state: string;
  next: { action: string; href: string } | { command: string };
}

function rowsOf(slug: string, connections: Connections, people: number | null, ai: string): Row[] {
  const facts = connections.facts;
  const host = connections.adapterLabel('host');
  return [
    {
      title: 'Remembers callers',
      state: people === null ? 'Remembers the people it talks to' : `Remembers ${plural(people, 'person', 'people')}`,
      next: { action: 'See them', href: '/contacts' },
    },
    {
      title: 'Answers from what you checked',
      state:
        facts === null || facts === 0
          ? 'Knows nothing you taught it yet'
          : `Knows ${plural(facts, 'fact', 'facts')} you gave it`,
      next: { command: teachCommand(slug) },
    },
    connections.has('calendar')
      ? {
          title: 'Sits in your meetings',
          state: 'Joins the meetings it is invited to',
          next: { action: 'Meetings', href: '/meetings' },
        }
      : {
          title: 'Sits in your meetings',
          state: 'Not in your meetings yet',
          next: { action: 'Connect invitations', href: reconfigurePath('calendar') },
        },
    {
      title: 'Follows your rules',
      state: rulesWords(connections),
      next: { action: 'Change', href: SETTINGS_PATH },
    },
    {
      title: 'Run by you',
      state: host ? `Runs on ${host}; important changes wait for your yes` : 'Important changes wait for your yes',
      next: { action: 'Approvals', href: '/approvals' },
    },
    {
      title: 'Works with your AI',
      state: ai,
      next: { action: 'Connect your AI', href: AI_PATH },
    },
  ];
}

/** Home's card: each of the six with how it stands and one next step. */
export function WhatItDoes({ slug }: { slug: string }) {
  const connections = useConnections(slug);
  const people = usePeople(slug);
  const use = useAiLastUse();
  if (!connections) return null;
  const ai = use === undefined ? 'Checking…' : lastUseWords(use);
  return (
    <section className="card what-it-does" aria-labelledby="what-it-does-title">
      <h2 id="what-it-does-title">What it does for you</h2>
      <ul>
        {rowsOf(slug, connections, people, ai).map((row) => (
          <li key={row.title}>
            <span className="step-text">
              <strong>{row.title}</strong>
              <span className="small muted">{row.state}</span>
              {'command' in row.next ? <code className="step-command">{row.next.command}</code> : null}
            </span>
            {'command' in row.next ? null : (
              <Link href={row.next.href} className="btn btn-secondary">
                {row.next.action}
                <span className="sr-only">: {row.title}</span>
              </Link>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
