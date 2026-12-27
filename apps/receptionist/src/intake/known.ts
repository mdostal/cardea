// What a setup interview knows without asking: what this install already holds (its company, what was checked on its
// website, the names in it), and what follows from an answer already given. All of it is written down as a guess, so
// it is never asked about, is read back once with the rest, and gives way to anything the person says or types.
// Pure functions; every value is data.
import { plain } from '../meetings/behaviour/text.js';
import { active, type Checklist, COMPANY, type Default, type Gap, gapsOf, keyOf } from './checklist.js';
import { asksSomething, sentences } from './hearing.js';
import { ITEMS } from './items.js';

const FACTS_MAX = 24;
const FACT_CHARS = 280;
const FACTS_CHARS = 3600;
const NAMES_MAX = 30;

export interface Known {
  /** What was read on the website or typed in, and a person let callers hear. */
  facts: string[];
  /** Names spelled right: the company, its people, its assistants. */
  names: string[];
}

export interface InstallKnowledge {
  company?: string;
  facts: readonly { kind: string; title: string; body: string }[];
  names: readonly string[];
}

const cut = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= max) return line;
  const kept = line.slice(0, max);
  return `${kept.slice(0, Math.max(kept.lastIndexOf(' '), max / 2)).trimEnd()}…`;
};

const DOES = /\bwhat (?:does|do) .{1,60} do\b|^(?:about us|what (?:we do|the company does)|services|our services)\b/i;
const HOURS = /\b(?:(?:opening|office|business|working) hours|when are you open|hours)\b/i;
const WHO = /\bwho\b|\babout\b|\bbased\b|\bhours\b/i;

/** Writes what the install holds into a new checklist. */
export function seed(list: Checklist, held: InstallKnowledge): void {
  const guess = (item: Gap['item'], value: string) => {
    if (list.company[item] === undefined && value !== '') list.company[item] = { state: 'assumed', value };
  };
  if (held.company !== undefined) guess('company_name', held.company);
  const does = held.facts.find(({ title }) => DOES.test(title));
  const offers = held.facts.filter(({ kind }) => kind === 'offer').map(({ title }) => title);
  guess('business', does ? cut(does.body, FACT_CHARS) : cut(offers.join(', '), FACT_CHARS));
  if (held.facts.length > 0) guess('may_say', 'What is already in your checked knowledge, such as from your website');
  const hours = held.facts.find(({ title }) => HOURS.test(title));
  if (hours !== undefined) guess('hours', cut(hours.body, FACT_CHARS));

  // The most telling ones first: who and what they are, then what they offer.
  const rank = ({ kind, title }: InstallKnowledge['facts'][number]) =>
    DOES.test(title) || WHO.test(title) ? 0 : kind === 'offer' ? 1 : 2;
  const facts: string[] = [];
  let length = 0;
  for (const fact of [...held.facts].sort((a, b) => rank(a) - rank(b)).slice(0, FACTS_MAX)) {
    const text = cut(`${fact.title}: ${fact.body}`, FACT_CHARS);
    if (length + text.length > FACTS_CHARS) break;
    facts.push(text);
    length += text.length;
  }
  const names = [...new Set([held.company, ...held.names].map((name) => name?.trim() ?? ''))].filter(Boolean);
  list.known = { facts, names: names.slice(0, NAMES_MAX) };
}

const ALONE =
  /\b(?:(?:im|i am|its|it is) (?:the only (?:one|person)|just me|only me|a one (?:man|woman|person))|(?:its|it is|just|only) me\b(?! (?:to|who|a|the)\b)|only (?:one|person) (?:at|in|here|there)|one (?:man|woman|person) (?:band|shop|show|company|business|team)|(?:work|works|working) (?:alone|by myself|on my own))/;
/** "I am the only person at the company": who is inside, and who takes the calls. */
export const saysAlone = (text: string): boolean =>
  sentences(text).some(
    (one) => !asksSomething(one) && ALONE.test(plain(one)) && !/\b(?:not|isnt|arent)\b/.test(plain(one)),
  );

const INSIDE =
  /\b(?:internal|inside|(?:my|our) own (?:team|people|staff|use)|(?:my|our) (?:team|staff|colleagues)|coworkers?)\b/;
const OUTSIDE =
  /\b(?:callers?|incoming calls?|customers?|clients?|leads?|prospects?|sales|visitors?|patients?|strangers|the public)\b/;

const BOOKS =
  /\b(?:book|books|booking|schedule|schedules|set up|arrange)\b.{0,40}\b(?:calls?|meetings?|appointments?|times?|slots?|visits?)\b|\b(?:appointments?|bookings?)\b/;

const NO_BOOKS = /\b(?:not|never|no|without)\b[^.]{0,30}\b(?:book|schedul|appointment)/;
const books = (said: string) => BOOKS.test(said) && !NO_BOOKS.test(said);

/**
 * What follows from what they said already, so that it is not asked. `alone` is whether they said that they are the
 * only one there.
 */
export function infer(list: Checklist, alone: boolean): void {
  const open = new Set(gapsOf(list).map(keyOf));
  const guess = (gap: Gap, by: Default) => {
    if (!open.has(keyOf(gap))) return;
    const one = active(list).find(({ id }) => id === gap.about);
    const items: Partial<Record<Gap['item'], unknown>> = one?.items ?? list.company;
    items[gap.item] = { state: 'assumed', ...by };
  };
  const company = (item: Gap['item'], by: Default) => guess({ item, about: COMPANY }, by);
  if (alone) {
    company('people', { value: 'Only you are inside; everybody else is outside' });
    company('hand_over_to', { value: 'You' });
  }
  // "Take a message or book a call" says that it books; each time still waits for a person.
  if (active(list).some(({ items }) => books(plain(items.purpose?.value ?? '')))) {
    company('booking', { value: ITEMS.booking.fallback, choice: 'hold' });
  }
  // The voice is chosen by ear on the page; a question about it in words only costs time.
  if (list.company.tone !== undefined) company('voice', { value: ITEMS.voice.fallback });
  const all = active(list);
  for (const one of all) {
    const job = one.items.purpose;
    if (job === undefined) continue;
    // With several, each was given its own calls when its job was.
    if (all.length > 1) guess({ item: 'call_kinds', about: one.id }, { value: job.value });
    const words = plain(`${one.label} ${job.value}`);
    const inside = INSIDE.test(words);
    if (inside === OUTSIDE.test(words)) continue;
    guess(
      { item: 'levels', about: one.id },
      inside
        ? { value: 'Your own people only', choice: 'inside' }
        : { value: ITEMS.levels.fallback, choice: 'outside' },
    );
  }
}
