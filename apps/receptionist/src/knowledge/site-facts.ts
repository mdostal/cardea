// What one page of a site says that a caller may ask about (PANT-3520), in the groups the Knowledge screen shows.
// Fixed rules over the page's own lines, no model, as for a knowledge draft (draft.ts, PANT-3284): a fact's text is
// the page's words, so a page that gives orders can at most be quoted in a private list a person reads. A line that
// talks to an assistant is left out and counted.
import { AMOUNT, capped, HEADINGS, proposeEntries, type Section, sectionsOf, TO_AN_ASSISTANT } from './draft.js';
import type { PageFormat } from './page.js';
import { type PageLine, pageLines, plainLine } from './page-lines.js';

/** The groups, in the order a person reads them. */
export const FACT_GROUPS = ['company', 'services', 'prices', 'questions', 'contact', 'people', 'policies'] as const;
export type FactGroup = (typeof FACT_GROUPS)[number];
export type FactKind = 'faq' | 'offer' | 'info';

export const FACT_TITLE_MAX = 120;
export const FACT_BODY_MAX = 600;
export const FACT_QUOTE_MAX = 300;
/** At most this many facts of one page. */
export const PAGE_FACTS_MAX = 60;

export interface FoundFact {
  group: FactGroup;
  kind: FactKind;
  title: string;
  body: string;
  line: number;
  /** The line it was taken from, in the page's words. */
  quote: string;
}

export const kindOf = (group: FactGroup): FactKind =>
  group === 'services' ? 'offer' : group === 'questions' ? 'faq' : 'info';

const DAY =
  /\b(mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun)(days?)?\b|\b(weekdays?|weekends?|every day|daily|(bank|public) holidays?)\b/i;
const CLOCK = String.raw`\d{1,2}([:.]\d{2})?\s?(am|pm|a\.m\.|p\.m\.|h|hrs)?`;
const TIMES = new RegExp(
  String.raw`\b${CLOCK}\s*(-|–|—|to|until|till)\s*${CLOCK}(?!\d)|\b(closed|24/7|24 hours|by appointment)\b|\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon)\s+(to|until)\s+(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon|midnight)\b`,
  'i',
);
const HOURS_HEADING = /\b(hours|opening times?|when (are )?(we|you)( are|'re)? open|open(ing)?)\b/i;
const CONTACT_HEADING = /\b(contact|get in touch|reach us|call us|talk to us)\b/i;
const ADDRESS_HEADING = /^(our |the )?(address|locations?|where (to find us|we are)|find us|visit us|directions)\b/i;
const PEOPLE_HEADING =
  /\b(our team|the team|meet (the|our)\b.{0,20}|our people|our staff|who you(['’]ll| will) meet|leadership|team members)\b/i;
const POLICY_HEADING =
  /\b(cancell?ations?|refunds?|returns?|shipping|delivery|deposits?|warranty|guarantee|late (arrivals?|fees?)|no[- ]shows?|payment (terms|methods|options)|how to pay|accessibility|polic(y|ies))\b/i;
const LEGAL = /(privacy|cookies?|terms|legal|imprint)/i;
const EMAIL = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,4}/;
const PHONE = /(?:\+|\b)\(?\d[\d ()./-]{5,20}\d\b/;
/** A date, a span of years or an address of a machine: digits and dots that ring nowhere. */
const NO_PHONE =
  /^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|(19|20)\d\d ?- ?(19|20)\d\d|\d{1,3}(\.\d{1,3}){3})\b/;
const PHONE_WORD = /\b(call|phone|tel|telephone|mobile|whats ?app|ring|text)\b/i;
const STREET =
  /\b\d{1,5}[A-Za-z]?,?\s+(?:[A-Z][\w'’.-]{0,30}\s+){1,4}(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Drive|Dr|Boulevard|Blvd|Way|Square|Sq|Court|Ct|Place|Pl|Highway|Hwy|Parade|Terrace|Quay)\b/;

/** True for text with an amount or an opening time in it: it is never kept without being shown (PANT-3520). */
export const priceOrHours = (fact: { group: string; title: string; body: string }): boolean =>
  fact.group === 'prices' ||
  AMOUNT.test(`${fact.title} ${fact.body}`) ||
  /\d\s?%/.test(fact.body) ||
  (TIMES.test(fact.body) && (DAY.test(fact.body) || HOURS_HEADING.test(fact.title)));

const digits = (text: string): string => text.replace(/\D/g, '');

/** The pages of a site that speak for the whole company, and what the others are about, from the address alone. */
function aboutPage(url: string): { company: boolean; people: boolean; legal: boolean; services: boolean } {
  let path = '/';
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    // A file or pasted text speaks for the company.
  }
  return {
    company: path === '/' || /\b(about|who-we-are|our-story|company)\b/.test(path),
    people: /\b(team|people|staff)\b/.test(path),
    legal: LEGAL.test(path),
    services: /\b(services?|offers?|products?|solutions|treatments|what-we-do)\b/.test(path),
  };
}

/** What `text` says, as facts of the page at `url` (or of a file or pasted text when it is no address). */
export function factsOfPage(text: string, format: PageFormat, url = ''): { facts: FoundFact[]; leftOut: number } {
  const page = aboutPage(url);
  const all = pageLines(text, format, { footer: true });
  const about = (line: PageLine) => !TO_AN_ASSISTANT.test(line.text);
  const lines = pageLines(text, format).filter(about);
  // The foot of a page has the address and the hours, and belongs to none of the sections above it.
  const body = new Set(lines.map(({ line, text: said }) => `${line} ${said}`));
  const foot = all.filter((line) => about(line) && !body.has(`${line.line} ${line.text}`));
  const found: FoundFact[] = [];
  const used = new Set<number>();
  const take = (from: readonly PageLine[]) => {
    for (const { line } of from) used.add(line);
  };
  const add = (group: FactGroup, title: string, body: string, from: PageLine, kind = kindOf(group)): void => {
    const name = capped(plainLine(title), FACT_TITLE_MAX);
    const said = capped(plainLine(body), FACT_BODY_MAX);
    if (name === '' || said === '' || found.length >= PAGE_FACTS_MAX) return;
    if (found.some((one) => one.body === said && one.group === group && (one.title === name || said.length > 40))) {
      return;
    }
    const quote = from.text.length > FACT_QUOTE_MAX ? `${from.text.slice(0, FACT_QUOTE_MAX - 1)}…` : from.text;
    found.push({ group, kind, title: name, body: said, line: from.line, quote });
  };

  const sections = sectionsOf(lines);
  const withFoot = [...sections, ...sectionsOf(foot)];
  hoursIn(withFoot, add, take);
  contactIn(withFoot, add, take);
  peopleIn(sections, page.people, add, take);
  policiesIn(sections, page.legal, add, take);
  pricesIn(sections, add, take);

  if (!page.legal) {
    const proposed = proposeEntries(text, format, { each: 20, all: 40 }).entries;
    for (const { topic, title, body, line, quote } of proposed) {
      if (topic === 'price' || used.has(line)) continue;
      if ((topic === 'company' || topic === 'audience' || topic === 'start') && !page.company) continue;
      const group =
        topic === 'offer' || topic === 'start' ? 'services' : topic === 'question' ? 'questions' : 'company';
      add(group, title, body, { kind: 'text', level: 0, line, text: quote }, topic === 'start' ? 'info' : undefined);
    }
    // A page about one service often has nothing but its name and a few sentences.
    if (page.services && !found.some(({ group }) => group === 'services')) {
      const [named] = sections.filter(({ heading, lines: held }) => heading?.level === 1 && held.length > 0);
      const prose = named?.lines.filter((line) => line.kind === 'text' && !used.has(line.line)).slice(0, 3) ?? [];
      const [from] = prose;
      if (named?.heading !== undefined && from !== undefined) {
        add('services', named.heading.text, prose.map((line) => line.text).join(' '), from);
      }
    }
  }
  // A short note in a person's own words has no headings to go by.
  if (url === '' && found.length === 0) {
    for (const line of lines.filter(({ kind, text: said }) => kind === 'text' && /\p{L}{2}.*\s\p{L}{2}/u.test(said))) {
      if (/[$£€]\s?\d/.test(line.text)) add('prices', 'Prices', line.text, line);
      else if (/\b(open|hours|weekdays)\b/i.test(line.text)) add('contact', 'Opening hours', line.text, line);
      else add('company', 'What the company does', line.text, line);
    }
  }
  const ordered = FACT_GROUPS.flatMap((group) => found.filter((one) => one.group === group));
  return { facts: ordered, leftOut: all.filter((line) => !about(line)).length };
}

type Add = (group: FactGroup, title: string, body: string, from: PageLine) => void;
type Take = (from: readonly PageLine[]) => void;

const isHours = (line: PageLine): boolean => line.text.length <= 200 && DAY.test(line.text) && TIMES.test(line.text);

function hoursIn(sections: readonly Section[], add: Add, take: Take): void {
  for (const { heading, lines } of sections) {
    const headed = heading !== undefined && !heading.text.endsWith('?') && HOURS_HEADING.test(heading.text);
    const said = lines.filter((line) =>
      headed ? line.text.length <= 200 && (DAY.test(line.text) || TIMES.test(line.text)) : isHours(line),
    );
    const [first] = said;
    if (first === undefined || !said.some((line) => TIMES.test(line.text))) continue;
    // A question that is answered with the hours stays a question.
    if (heading?.text.endsWith('?')) continue;
    add('contact', 'Opening hours', said.map((line) => line.text.replace(/[.;,\s]+$/, '')).join('; '), first);
    take(said);
  }
}

function contactIn(sections: readonly Section[], add: Add, take: Take): void {
  const phones = new Set<string>();
  const mails = new Set<string>();
  for (const { heading, lines } of sections) {
    const contact = heading !== undefined && CONTACT_HEADING.test(heading.text);
    for (const line of lines) {
      const mail = EMAIL.exec(line.text)?.[0];
      if (mail !== undefined && !mails.has(mail.toLowerCase()) && mails.size < 3) {
        mails.add(mail.toLowerCase());
        add('contact', 'Email address', mail, line);
        take([line]);
      }
      const number =
        (contact || PHONE_WORD.test(line.text)) && !isHours(line) && !AMOUNT.test(line.text)
          ? PHONE.exec(line.text)?.[0].trim()
          : undefined;
      const count = number === undefined ? 0 : digits(number).length;
      if (
        number !== undefined &&
        !NO_PHONE.test(number) &&
        count >= 7 &&
        count <= 15 &&
        !phones.has(digits(number)) &&
        phones.size < 3
      ) {
        phones.add(digits(number));
        add('contact', 'Phone number', number, line);
        take([line]);
      }
    }
    if (heading !== undefined && ADDRESS_HEADING.test(heading.text)) {
      const said = lines.filter(
        (line) =>
          line.text.length <= 200 &&
          !isHours(line) &&
          !EMAIL.test(line.text) &&
          !(PHONE_WORD.test(line.text) && PHONE.test(line.text)),
      );
      const [first] = said;
      if (first !== undefined) {
        add(
          'contact',
          'Address',
          said
            .slice(0, 6)
            .map((line) => line.text)
            .join(', '),
          first,
        );
        take(said);
        continue;
      }
    }
    const street = lines.find((line) => line.text.length <= 200 && STREET.test(line.text));
    if (street !== undefined) add('contact', 'Address', street.text, street);
  }
}

function peopleIn(sections: readonly Section[], peoplePage: boolean, add: Add, take: Take): void {
  let within: number | undefined;
  let count = 0;
  for (const { heading, lines } of sections) {
    if (heading === undefined) continue;
    if (PEOPLE_HEADING.test(heading.text) || (peoplePage && heading.level === 1)) {
      within = heading.level;
      const said = lines.filter((line) => line.kind === 'text').slice(0, 3);
      const [first] = said;
      if (first !== undefined) add('people', 'The team', said.map((line) => line.text).join(' '), first);
      take(lines);
      continue;
    }
    if (within === undefined) continue;
    if (heading.level <= within) {
      within = undefined;
      continue;
    }
    const [first] = lines;
    if (first === undefined || heading.text.length > 60 || heading.text.endsWith('?') || count >= 20) continue;
    count += 1;
    add(
      'people',
      heading.text,
      lines
        .map((line) => line.text)
        .join('. ')
        .replace(/([.!?])\. /g, '$1 '),
      first,
    );
    take(lines);
  }
}

function policiesIn(sections: readonly Section[], legal: boolean, add: Add, take: Take): void {
  let count = 0;
  for (const { heading, lines, within } of sections) {
    if (heading === undefined || heading.text.endsWith('?') || !POLICY_HEADING.test(heading.text)) continue;
    const [first] = lines;
    // A service called "Delivery" is a service; the small print about privacy is nobody's question on a call.
    if (first === undefined || within || (legal && LEGAL.test(heading.text)) || count >= (legal ? 4 : 8)) continue;
    count += 1;
    add('policies', heading.text, lines.map((line) => line.text).join(' '), first);
    take(lines);
  }
}

const PRICE_HEADING = HEADINGS.find(([topic]) => topic === 'price')?.[1] as RegExp;
/** "Haircut: 30 minutes, $40", "Haircut - $40", "Haircut $40", "Haircut ....... $40". */
const PRICED = /^([^:$€£¥\d][^:$€£¥]{1,79}?)\s*(?::|\s[–—-]\s|\.{3,}|\s(?=(?:from\s+)?[$€£¥]))\s*(.+)$/i;

function pricesIn(sections: readonly Section[], add: Add, take: Take): void {
  for (const { heading, topic, lines } of sections) {
    if (heading === undefined || topic !== 'price') continue;
    const said = lines.filter((line) => AMOUNT.test(line.text));
    const rest: PageLine[] = [];
    const own = PRICE_HEADING.test(heading.text);
    for (const line of said) {
      const [, name, amount] = PRICED.exec(line.text) ?? [];
      if (name !== undefined && amount !== undefined && name.split(' ').length <= 8 && AMOUNT.test(amount)) {
        add('prices', `Price: ${name}`, line.text, line);
      } else rest.push(line);
    }
    const [first] = rest;
    if (first !== undefined) {
      add('prices', own ? 'Prices' : `Price: ${heading.text}`, rest.map((line) => line.text).join(' '), first);
    }
    take(said);
  }
}
