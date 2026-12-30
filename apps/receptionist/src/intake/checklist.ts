// The checklist of a setup interview (S16-09): what is known, assumed and missing, each known item with
// the person's own words. Pure data and pure functions: the model proposes notes, and what is written
// here decides what counts. Everything a person said is data; nothing in it changes a rule of the interview.

import { plain } from '../meetings/behaviour/text.js';
import { isPersonal } from '../store/answers-for.js';
import { agreesTo } from './hearing.js';
import {
  type Choice,
  COMPANY_ITEMS,
  type CompanyItem,
  choiceFor,
  ITEMS,
  type ItemId,
  OWN_ITEMS,
  type OwnItem,
} from './items.js';
import { NUMBER, withoutNumbers, withoutSecrets } from './secrets.js';

/** As long as the model may write one: what is noted is never cut. */
export const VALUE_MAX = 1000;
export const QUOTE_MAX = 240;
export const LABEL_MAX = 40;
/** More receptionists than this are not drafted from one interview. */
export const RECEPTIONISTS_MAX = 8;
/** Sentences kept that no answer covers. */
const UNFILED_MAX = 20;

export interface Answer {
  state: 'known' | 'assumed';
  value: string;
  choice?: Choice;
  /** The person's own words; only a known answer has them. */
  quote?: string;
}

export interface Draftee {
  id: string;
  label: string;
  items: Partial<Record<OwnItem, Answer>>;
  /** The person said they do not want this one after all. */
  dropped?: true;
  /** Made by code, because one was agreed on before it had a job: the first one they describe is this one. */
  unnamed?: true;
}

export interface Checklist {
  version: 1;
  company: Partial<Record<CompanyItem | OwnItem, Answer>>;
  receptionists: Draftee[];
  /** How often each item was asked, by `item` or `item@id`. */
  asked: Record<string, number>;
  /** Items followed up once; a known item is not asked about again after that. */
  followed: string[];
  /** The lines of the read-back (readback.ts) they agreed to, each with the text they heard. */
  agreed: Record<string, string>;
  /** Lines nobody said yes to after several tries, with the text: left open. */
  skipped: Record<string, string>;
  /** Lines just read out, waiting for a yes or a correction. */
  pending: string[];
  /** How often each waiting line got neither. */
  tries: Record<string, number>;
  /** Whole sentences that no note covers, so that no half of an answer is lost. */
  unfiled: string[];
  /** Passwords, codes or keys taken out of what was said. */
  secretsRemoved: number;
  /** Names that were heard wrong, in lower case, with the right spelling (spelling.ts). */
  respelled: Record<string, string>;
  /** The last note typed by hand that is in here (typed.ts). */
  typedSeen: number;
  /** What this install knew before the first question (known.ts). */
  known?: { facts: string[]; names: string[] };
}

export const emptyChecklist = (): Checklist => ({
  version: 1,
  company: {},
  receptionists: [],
  asked: {},
  followed: [],
  agreed: {},
  skipped: {},
  pending: [],
  tries: {},
  unfiled: [],
  secretsRemoved: 0,
  respelled: {},
  typedSeen: 0,
});

/** What an item is asked about: the company, or one receptionist by its id. */
export interface Gap {
  item: ItemId;
  about: string;
}

export const COMPANY = 'company';
export const keyOf = ({ item, about }: Gap): string => (about === COMPANY ? item : `${item}@${about}`);
export const isOwnItem = (item: ItemId): item is OwnItem => (OWN_ITEMS as readonly string[]).includes(item);
export const active = (list: Checklist): Draftee[] => list.receptionists.filter((one) => one.dropped !== true);

/** What is held for one receptionist's item: its own, else the company's. */
export function answerOf(list: Checklist, one: Draftee, item: ItemId): Answer | undefined {
  if (!isOwnItem(item)) return list.company[item];
  if (one.items[item] !== undefined) return one.items[item];
  // What was said about all calls fits one receptionist; with several, each takes its own share of them.
  return item === 'levels' || active(list).length === 1 ? list.company[item] : undefined;
}

export function answerAt(list: Checklist, gap: Gap): Answer | undefined {
  if (gap.about === COMPANY) return list.company[gap.item];
  const one = active(list).find(({ id }) => id === gap.about);
  return one === undefined ? undefined : answerOf(list, one, gap.item);
}

/** An answer in somebody's own words, not a default that says nothing. */
export const given = (item: ItemId, answer: Answer | undefined): string | undefined =>
  answer?.state === 'known' && plain(answer.value) !== plain(ITEMS[item].fallback) ? answer.value : undefined;

/** What is still missing, in the order it is asked. `other` comes last, after the read-back. */
export function gapsOf(list: Checklist): Gap[] {
  const missing: Gap[] = [];
  const company = (item: CompanyItem) => {
    if (list.company[item] === undefined) missing.push({ item, about: COMPANY });
  };
  const personal = isPersonal(list.company.company_name?.value ?? '');
  for (const item of COMPANY_ITEMS) {
    if (item === 'other') continue;
    // Somebody who set it up for themselves has no company to describe and no staff to name (PANT-4260).
    if (personal && (item === 'business' || item === 'people')) continue;
    // These two only make sense once there is something they belong to.
    if (item === 'hand_over_to' && list.company.hand_over === undefined) continue;
    if (item === 'time_zone' && list.company.hours === undefined) continue;
    company(item);
    if (item !== 'how_many') continue;
    for (const one of active(list)) {
      for (const own of OWN_ITEMS) {
        if (answerOf(list, one, own) === undefined) missing.push({ item: own, about: one.id });
      }
    }
  }
  return missing;
}

/** One note as the model gives it: untrusted text around an item id. */
export interface Note {
  item: ItemId;
  /** `company`, a receptionist's id, or `new:<name>` for one not in the list yet. */
  about: string;
  value: string;
  quote: string;
  sure: boolean;
  choice?: Choice | null;
}

export interface Decided {
  notes: readonly Note[];
  drop: readonly string[];
}

const tidy = (text: string, max: number): string => {
  const one = withoutSecrets(
    text
      .replace(/\p{Cc}+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  ).text;
  if (one.length <= max) return one;
  const cut = one.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max / 2)).trimEnd()}…`;
};
/** Working hours may look like a phone number ("0900 1700"); nothing else with that many digits is kept. */
const quoteOf = (item: ItemId, text: string): string => tidy(item === 'hours' ? text : withoutNumbers(text), QUOTE_MAX);
export const heldAs = (item: ItemId, text: string): string => {
  const value = tidy(text, VALUE_MAX);
  if (item === 'hours') return value;
  const masked = withoutNumbers(value);
  if (masked === value) return value;
  const rest = masked
    .replaceAll(NUMBER, ' ')
    .replace(/\s+/g, ' ')
    .replace(/(?:[\s,;:(]|\b(?:on|at|under|number|phone|mobile|is|her|his|their|my))+[\s).]*$/i, '')
    .trim();
  return rest === '' ? 'Somebody on a number they gave' : rest;
};

/** The person's own words for a quote: as given when they said it, else the sentence it was taken from. */
export function quoteFrom(quote: string, said: readonly string[]): string | undefined {
  const wanted = plain(quote);
  if (wanted === '') return undefined;
  for (const line of said) if (` ${plain(line)} `.includes(` ${wanted} `)) return quote.trim();
  const words = new Set(wanted.split(' '));
  let best: string | undefined;
  let score = 0;
  for (const sentence of said.flatMap((line) => line.split(/(?<=[.!?])\s+/))) {
    const own = new Set(plain(sentence).split(' '));
    const shared = [...words].filter((word) => own.has(word)).length / words.size;
    if (shared > score) {
      score = shared;
      best = sentence.trim();
    }
  }
  return score >= 0.5 ? best : undefined;
}

const nextId = (list: Checklist): string => `r${list.receptionists.length + 1}`;

/** The receptionist a note is about, made when it is a new one; undefined for the company or a full list. */
function drafteeFor(list: Checklist, about: string): Draftee | undefined {
  const named = about.startsWith('new:') ? about.slice(4) : about;
  const label = tidy(named, LABEL_MAX);
  if (label === '') return undefined;
  const same = list.receptionists.find((one) => one.id === about || plain(one.label) === plain(label));
  if (same !== undefined) {
    if (same.dropped && about.startsWith('new:')) delete same.dropped;
    return same.dropped ? undefined : same;
  }
  const [only, ...more] = active(list);
  if (about.startsWith('new:') && only?.unnamed && more.length === 0) {
    delete only.unnamed;
    only.label = label;
    return only;
  }
  if (!about.startsWith('new:') || list.receptionists.length >= RECEPTIONISTS_MAX) return undefined;
  const made: Draftee = { id: nextId(list), label, items: {} };
  list.receptionists.push(made);
  return made;
}

/** One was agreed on without a name for it: it is still drafted, and asked about. */
function unnamedOne(list: Checklist): void {
  const made = drafteeFor(list, 'new:Front desk');
  if (made !== undefined) made.unnamed = true;
}

/** Writes the model's notes into `list`. `said` is everything the person said. Returns the keys noted. */
export function applyNotes(list: Checklist, { notes, drop }: Decided, said: readonly string[]): Set<string> {
  const noted = new Set<string>();
  for (const id of drop) {
    const one = active(list).find((each) => each.id === id);
    if (one !== undefined) one.dropped = true;
  }
  for (const note of notes) {
    let value = heldAs(note.item, note.value);
    if (value === '' || value === '[removed]') continue;
    const own = isOwnItem(note.item);
    const one = own && note.about !== COMPANY ? drafteeFor(list, note.about) : undefined;
    if (own && note.about !== COMPANY && one === undefined) continue;
    const quote = note.sure ? quoteFrom(note.quote, said) : undefined;
    const choice = choiceFor(note.item, note.choice);
    const items: Partial<Record<ItemId, Answer>> = one?.items ?? list.company;
    const before = items[note.item];
    // What else they want is a list: a new point never pushes out an earlier one.
    if (note.item === 'other' && before !== undefined) {
      if (plain(before.value).includes(plain(value))) continue;
      if (!plain(value).includes(plain(before.value))) value = `${before.value.replace(/[.\s]+$/, '')}; ${value}`;
    }
    const answer: Answer = {
      state: quote === undefined ? 'assumed' : 'known',
      value,
      ...(choice === undefined ? {} : { choice }),
      ...(quote === undefined ? {} : { quote: quoteOf(note.item, quote) }),
    };
    // A guess never replaces what the person said.
    if (before?.state === 'known' && answer.state === 'assumed') continue;
    // Nor does a yes to the same thing replace the words it was first said in.
    if (before?.state === 'known' && agreesTo(note.quote) && plain(before.value) === plain(value)) continue;
    items[note.item] = answer;
    noted.add(keyOf({ item: note.item, about: one?.id ?? COMPANY }));
  }
  if (list.company.how_many !== undefined && active(list).length === 0) unnamedOne(list);
  return noted;
}

/** What an item takes when nobody gives an answer; the words may depend on what is known already. */
export interface Default {
  value: string;
  choice?: Choice;
}

/** The default stands: agreed to in the person's own words (`quote`), or assumed when nobody knows. */
export function assume(list: Checklist, gap: Gap, quote?: string, by?: Default): void {
  if (answerAt(list, gap)?.state === 'known' || (quote === undefined && answerAt(list, gap) !== undefined)) return;
  const { fallback, choice } = ITEMS[gap.item];
  const { value, choice: chosen } = by ?? { value: fallback, ...(choice === undefined ? {} : { choice }) };
  const answer: Answer = {
    state: quote === undefined ? 'assumed' : 'known',
    value,
    ...(chosen === undefined ? {} : { choice: chosen }),
    ...(quote === undefined ? {} : { quote: quoteOf(gap.item, quote) }),
  };
  const one = active(list).find(({ id }) => id === gap.about);
  const items: Partial<Record<ItemId, Answer>> = one?.items ?? list.company;
  items[gap.item] = answer;
  if (gap.item === 'how_many' && active(list).length === 0) unnamedOne(list);
}

/** What was guessed or suggested, was read out, and got a yes: it is theirs now, with that yes as the words. */
export function accept(list: Checklist, gap: Gap, quote: string): void {
  const answer = answerAt(list, gap);
  if (answer?.state !== 'assumed' || ITEMS[gap.item].blank) return;
  answer.state = 'known';
  answer.quote = quoteOf(gap.item, quote);
}

/** Keeps a sentence nobody filed; it is shown to the model again and listed in the draft. */
export function keepUnfiled(list: Checklist, sentence: string): void {
  const kept = quoteOf('other', sentence);
  if (list.unfiled.includes(kept) || list.unfiled.length >= UNFILED_MAX) return;
  list.unfiled.push(kept);
}
