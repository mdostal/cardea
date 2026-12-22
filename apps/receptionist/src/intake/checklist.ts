// The checklist of a setup interview (S16-09): what is known, assumed and missing, each known item with
// the person's own words. Pure data and pure functions: the model proposes notes, and what is written
// here decides what counts. Everything a person said is data; nothing in it changes a rule of the interview.
import { plain } from '../meetings/behaviour/text.js';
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
import { withoutSecrets } from './secrets.js';

export const VALUE_MAX = 300;
export const QUOTE_MAX = 240;
export const LABEL_MAX = 40;
/** More receptionists than this are not drafted from one interview. */
export const RECEPTIONISTS_MAX = 8;
/** A summary is read out this often at most; after that it stays open for the operator. */
export const READINGS_MAX = 3;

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
  readings: number;
  /** Its summary was read out and is still as it was read. */
  readBack: boolean;
  confirmed: boolean;
}

export interface Checklist {
  version: 1;
  company: Partial<Record<CompanyItem | OwnItem, Answer>>;
  receptionists: Draftee[];
  /** How often each item was asked, by `item` or `item@id`. */
  asked: Record<string, number>;
  /** Items followed up once; a known item is not asked about again after that. */
  followed: string[];
  /** Passwords, codes or keys taken out of what was said. */
  secretsRemoved: number;
}

export const emptyChecklist = (): Checklist => ({
  version: 1,
  company: {},
  receptionists: [],
  asked: {},
  followed: [],
  secretsRemoved: 0,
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

/** What is still missing, in the order it is asked. `other` comes last, after the summaries. */
export function gapsOf(list: Checklist): Gap[] {
  const missing: Gap[] = [];
  const company = (item: CompanyItem) => {
    if (list.company[item] === undefined) missing.push({ item, about: COMPANY });
  };
  for (const item of COMPANY_ITEMS) {
    if (item === 'other') continue;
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

/** The receptionist whose summary is read out next, once nothing is missing. */
export const toConfirm = (list: Checklist): Draftee | undefined =>
  active(list).find((one) => !one.confirmed && one.readings < READINGS_MAX);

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
  const cut = one.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), max / 2)).trimEnd();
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
  if (!about.startsWith('new:') || list.receptionists.length >= RECEPTIONISTS_MAX) return undefined;
  const made: Draftee = { id: nextId(list), label, items: {}, readings: 0, readBack: false, confirmed: false };
  list.receptionists.push(made);
  return made;
}

/** What a summary says (lines.ts); a change of anything else leaves an agreed summary as it is. */
const IN_SUMMARY: readonly ItemId[] = ['purpose', 'call_kinds', 'levels', 'never_say', 'hand_over', 'booking'];

/** A summary that was read out no longer says what is held. */
const reopen = (one: Draftee): void => {
  one.confirmed = false;
  one.readBack = false;
};

/** Writes the model's notes into `list`. `said` is everything the person said. Returns the keys noted. */
export function applyNotes(list: Checklist, { notes, drop }: Decided, said: readonly string[]): Set<string> {
  const noted = new Set<string>();
  for (const id of drop) {
    const one = active(list).find((each) => each.id === id);
    if (one !== undefined) one.dropped = true;
  }
  for (const note of notes) {
    const value = tidy(note.value, VALUE_MAX);
    if (value === '' || value === '[removed]') continue;
    const own = isOwnItem(note.item);
    const one = own && note.about !== COMPANY ? drafteeFor(list, note.about) : undefined;
    if (own && note.about !== COMPANY && one === undefined) continue;
    const quote = note.sure ? quoteFrom(note.quote, said) : undefined;
    const choice = choiceFor(note.item, note.choice);
    const answer: Answer = {
      state: quote === undefined ? 'assumed' : 'known',
      value,
      ...(choice === undefined ? {} : { choice }),
      ...(quote === undefined ? {} : { quote: tidy(quote, QUOTE_MAX) }),
    };
    const items: Partial<Record<ItemId, Answer>> = one?.items ?? list.company;
    const before = items[note.item];
    // A guess never replaces what the person said.
    if (before?.state === 'known' && answer.state === 'assumed') continue;
    items[note.item] = answer;
    noted.add(keyOf({ item: note.item, about: one?.id ?? COMPANY }));
    if (before !== undefined && plain(before.value) === plain(value) && before.choice === answer.choice) continue;
    if (IN_SUMMARY.includes(note.item)) for (const each of one === undefined ? active(list) : [one]) reopen(each);
  }
  // One was agreed on without a name for it: it is still drafted, and asked about.
  if (list.company.how_many !== undefined && active(list).length === 0) drafteeFor(list, 'new:Front desk');
  return noted;
}

/** The default stands: agreed to in the person's own words (`quote`), or assumed when nobody knows. */
export function assume(list: Checklist, gap: Gap, quote?: string): void {
  if (answerAt(list, gap) !== undefined) return;
  const { fallback, choice } = ITEMS[gap.item];
  const answer: Answer = {
    state: quote === undefined ? 'assumed' : 'known',
    value: fallback,
    ...(choice === undefined ? {} : { choice }),
    ...(quote === undefined ? {} : { quote: tidy(quote, QUOTE_MAX) }),
  };
  const one = active(list).find(({ id }) => id === gap.about);
  const items: Partial<Record<ItemId, Answer>> = one?.items ?? list.company;
  items[gap.item] = answer;
  if (gap.item === 'how_many' && active(list).length === 0) drafteeFor(list, 'new:Front desk');
}
