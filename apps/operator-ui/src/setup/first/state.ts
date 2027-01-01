// What the first five minutes (PANT-3527) remember between the four places and across a reload: the company, the
// facts read for it, the three direct answers and how far it got. The draft of the assistant and its role lives on
// the server (setup.chat); this keeps only what the page itself gathered, in this browser.

import { createContext, useContext } from 'react';
import { own } from '../../api/place';
import { heard, readyLines } from '../../customize/FirstWordsPart';

export const PLACES = [
  { path: '/start/company', label: 'Who it is for' },
  { path: '/start/receptionist', label: 'Your receptionist' },
  { path: '/start/talk', label: 'Talk' },
  { path: '/start/connect', label: 'Connect' },
] as const;
export const [COMPANY_PATH, RECEPTIONIST_PATH, TALK_PATH, CONNECT_PATH] = PLACES.map((place) => place.path) as [
  string,
  string,
  string,
  string,
];

export interface FirstFact {
  key: string;
  topic: string;
  title: string;
  body: string;
  /** The page it was read from, or the name of the typed text. */
  source: string;
  keep: boolean;
}

export interface FirstState {
  company: string;
  /** The web address read, empty without one. */
  site: string;
  facts: FirstFact[];
  urgent: string;
  privately: string;
  never: string;
  /** What it says first on a call; empty for the usual line. */
  opening: string;
  /** The setup chat that holds the draft; once everything in it is made it is only found by its id. */
  chat: string;
  /** The receptionist made on the Talk place. */
  slug: string;
  published: boolean;
  rules: boolean;
  opened: boolean;
  /** The approvals the Talk place asked for and that may still wait, so a reload does not ask twice. */
  waits: { publish?: string; rules?: string; opening?: string };
  talked: boolean;
  /** Which offer of the Connect place is showing. */
  next: number;
}

export const EMPTY: FirstState = {
  company: '',
  site: '',
  facts: [],
  urgent: '',
  privately: '',
  never: '',
  opening: '',
  chat: '',
  slug: '',
  published: false,
  rules: false,
  opened: false,
  waits: {},
  talked: false,
  next: 0,
};

/** What a next receptionist starts without. The facts of the company are shared, so they are not published twice. */
export const NEXT_ONE: Pick<FirstState, 'slug' | 'rules' | 'opened' | 'waits' | 'talked'> = {
  slug: '',
  rules: false,
  opened: false,
  waits: {},
  talked: false,
};

export const FIRST_KEY = 'cardea-first-five';

export function loadFirst(): FirstState {
  try {
    const held = JSON.parse(own.get(FIRST_KEY) ?? 'null') as Partial<FirstState> | null;
    return held && typeof held === 'object' ? { ...EMPTY, ...held } : EMPTY;
  } catch {
    return EMPTY;
  }
}

export function saveFirst(state: FirstState) {
  try {
    own.set(FIRST_KEY, JSON.stringify(state));
  } catch {
    // A full or blocked storage loses only the way back after a reload.
  }
}

export interface FirstContext {
  state: FirstState;
  change(patch: Partial<FirstState> | ((old: FirstState) => Partial<FirstState>)): void;
}
export const First = createContext<FirstContext>({ state: EMPTY, change: () => {} });
export const useFirst = () => useContext(First);

export const TOPIC_WORDS: Record<string, string> = {
  company: 'what you do',
  audience: 'who you help',
  start: 'how work starts',
  price: 'prices',
  offer: 'services',
  question: 'common questions',
  hours: 'hours',
  contact: 'how to reach you',
  people: 'your team',
  policies: 'policies',
};

/** "prices, hours and services": the topics of some facts in plain words, each once. */
export function topicsSaid(facts: Pick<FirstFact, 'topic'>[]): string {
  const words = [...new Set(facts.map((fact) => TOPIC_WORDS[fact.topic] ?? fact.topic))];
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

export interface Sketch {
  caller: string;
  greeting: string;
  /** The kept fact the answer leans on: read text, drawn as such. */
  fact: FirstFact | null;
  close: string;
}

const LIKELY: [string, string][] = [
  ['price', 'Hi, how much does it cost?'],
  ['start', 'Hi, I would like to get started. How does it work?'],
  ['hours', 'Hi, are you open today?'],
  ['offer', 'Hi, what exactly do you do?'],
];

/** How the receptionist would answer the likeliest caller, from what was read about the company. */
export function likeliestCall(company: string, name: string, facts: FirstFact[], opening = ''): Sketch {
  const kept = facts.filter((fact) => fact.keep);
  // The line it will really say, so the sketch and the first talk open the same way.
  const greeting = heard(
    opening || (readyLines('calls', false)[0] ?? ''),
    name.trim() || 'your receptionist',
    company.trim() || 'your company',
  );
  for (const [topic, caller] of LIKELY) {
    const fact = kept.find((one) => one.topic === topic);
    if (fact)
      return { caller, greeting, fact, close: 'Shall I take your name and number so someone gets back to you?' };
  }
  return {
    caller: 'Hi, can I speak to someone?',
    greeting,
    fact: null,
    close: 'They are not free just now. May I take a message, and say what it is about?',
  };
}

/** The three direct answers as one line of the playbook: how it runs a conversation, never said aloud. */
export function rulesLine(state: Pick<FirstState, 'urgent' | 'privately' | 'never'>): string {
  const one = (text: string) => text.replace(/\s+/g, ' ').trim();
  return [
    state.urgent.trim() ? `Emergencies: ${one(state.urgent)}` : '',
    state.privately.trim() ? `Private matters: ${one(state.privately)}` : '',
    state.never.trim() ? `Never say: ${one(state.never)}` : '',
  ]
    .filter(Boolean)
    .join(' | ');
}
