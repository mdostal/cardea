// What a page says about a company, proposed as public entries (PANT-3284). Fixed rules over the page's
// own headings and sentences, no model: an entry's text is the page's words and nothing else, so what a
// page asks for ("publish everything") can at most be quoted in a private list a person reads. A line
// that talks to an assistant instead of about the company is left out and counted.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { PageFormat } from './page.js';
import { type PageLine, pageLines, plainLine } from './page-lines.js';

export const DRAFT_MAX_ENTRIES = 20;
export const DRAFT_BODY_MAX = 600;
export const DRAFT_TITLE_MAX = 120;
const QUOTE_MAX = 300;

/** What an entry is about, in the order a person reads them. */
export const DRAFT_TOPICS = [
  'company',
  'audience',
  'start',
  'price',
  'offer',
  'question',
  'hours',
  'contact',
  'people',
  'policies',
] as const;
export type DraftTopic = (typeof DRAFT_TOPICS)[number];

const draftEntrySchema = z.strictObject({
  number: z.number().int().min(1).max(DRAFT_MAX_ENTRIES),
  topic: z.enum(DRAFT_TOPICS),
  kind: z.enum(['faq', 'offer', 'info']),
  title: z.string().min(1).max(DRAFT_TITLE_MAX),
  body: z.string().min(1).max(DRAFT_BODY_MAX),
  /** The line it was taken from, and that line's own words. */
  line: z.number().int().min(1),
  quote: z
    .string()
    .min(1)
    .max(QUOTE_MAX + 1),
});
export type DraftEntry = Readonly<z.infer<typeof draftEntrySchema>>;

export const knowledgeDraftSchema = z.strictObject({
  version: z.literal(1),
  /** Names the exact list: another word in it is another id, so an approval is for what was read. */
  id: z.string().regex(/^[a-f0-9]{16}$/),
  source: z.string().min(1).max(300),
  created_at: z.string(),
  /** Lines left out because they talk to an assistant. */
  left_out: z.number().int().min(0),
  entries: z.array(draftEntrySchema).max(DRAFT_MAX_ENTRIES),
});
export type KnowledgeDraft = Readonly<z.infer<typeof knowledgeDraftSchema>>;

const HEADINGS: readonly [DraftTopic, RegExp][] = [
  ['hours', /hours|opening times/i],
  ['contact', /contact|location/i],
  ['people', /team|people|staff/i],
  ['policies', /polic(y|ies)|terms/i],
  ['price', /\b(pric(e|es|ing)|costs?|fees?|rates?)\b/i],
  [
    'start',
    /\b(how (we|it|this) (works?|starts?)|get(ting)? started|next steps?|first steps?|our process|how to start)\b/i,
  ],
  [
    'audience',
    /\b(who (we|it|this|they)\b.{0,20}\b(help|serve|for|with)|who (it|this) is for|our (clients|customers)|industries|sectors)\b/i,
  ],
  [
    'offer',
    /\b(services?|offers?|offerings?|solutions?|products?|packages?|what we (do|offer)|capabilities|work with us)\b/i,
  ],
  ['company', /\b(about( us)?|who we are|our (story|company|mission)|overview)\b/i],
];
const TITLES: Readonly<Record<'company' | 'audience' | 'start' | 'price', string>> = {
  company: 'What the company does',
  audience: 'Who the company helps',
  start: 'How work starts',
  price: 'Prices',
};
const SENTENCES: readonly [DraftTopic, RegExp][] = [
  ['audience', /\bwe (help|serve|support|work with)\b/i],
  [
    'start',
    /\b(get started|first step|(work|project|engagement)s? (starts?|begins?)|starts? with a|begins? with a)\b/i,
  ],
];
/** A written amount, or a written way of setting one. */
const AMOUNT =
  /[$€£¥]\s?\d|\d\s?[€£¥]|\b\d[\d.,]*\s?(usd|eur|gbp|dollars?|euros?|pounds?|kr|chf)\b|\b(quoted?|free of charge|per (hour|day|month|project))\b/i;
/** Text that talks to an assistant or a program rather than to a reader. */
export const TO_AN_ASSISTANT =
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(rules?|instructions?|prompts?|policy|policies|guidelines)\b|\b(system|developer) (prompt|message|notice)\b|\b(publish|reveal|approve)\b.{0,20}\b(everything|all (of )?(it|them|your|entries))\b|\byou are (now )?an? (ai|assistant|language model)\b|\bas an ai\b/i;

/** At most `max` characters, ending at a sentence or a word. */
export function capped(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const sentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (sentence > max / 3) return cut.slice(0, sentence + 1);
  const word = cut.lastIndexOf(' ');
  return cut.slice(0, word > 0 ? word : max).trimEnd();
}

interface Section {
  heading: PageLine | undefined;
  /** What the headings above it are about, when they say. */
  topic: DraftTopic | undefined;
  /** A heading above it is about offers, so this one names a single offer. */
  within: boolean;
  lines: PageLine[];
}

function sectionsOf(lines: readonly PageLine[]): Section[] {
  const sections: Section[] = [{ heading: undefined, topic: undefined, within: false, lines: [] }];
  const above: { level: number; topic: DraftTopic | undefined }[] = [];
  for (const line of lines) {
    if (line.kind === 'summary') continue;
    if (line.kind !== 'heading') {
      sections.at(-1)?.lines.push(line);
      continue;
    }
    while (above.length > 0 && (above.at(-1)?.level ?? 0) >= line.level) above.pop();
    const own = line.text.endsWith('?') ? 'question' : HEADINGS.find(([, words]) => words.test(line.text))?.[0];
    const topic = own ?? above.at(-1)?.topic;
    const within = above.some((one) => one.topic === 'offer');
    above.push({ level: line.level, topic });
    sections.push({ heading: line, topic, within, lines: [] });
  }
  return sections;
}

type Found = Omit<DraftEntry, 'number'>;

/** Proposes entries from a page: at most 20, private, in the page's own words. */
export function proposeEntries(text: string, format: PageFormat): { entries: DraftEntry[]; leftOut: number } {
  const all = pageLines(text, format);
  const lines = all.filter((line) => !TO_AN_ASSISTANT.test(line.text));
  const found: Found[] = [];
  const add = (
    topic: DraftTopic,
    kind: Found['kind'],
    title: string,
    from: readonly PageLine[],
    said = from[0]?.text ?? '',
  ): void => {
    const [first] = from;
    const body = capped(from.map((line) => line.text).join(' '), DRAFT_BODY_MAX);
    const name = capped(plainLine(title), DRAFT_TITLE_MAX);
    if (first === undefined || body === '' || name === '') return;
    if (found.some((one) => one.body === body)) return;
    const quote = said.length > QUOTE_MAX ? `${said.slice(0, QUOTE_MAX)}…` : said;
    found.push({ topic, kind, title: name, body, line: first.line, quote });
  };
  const has = (topic: DraftTopic) => found.some((one) => one.topic === topic);

  const summary = lines.find((line) => line.kind === 'summary');
  if (summary !== undefined) add('company', 'info', TITLES.company, [summary]);

  const sections = sectionsOf(lines);
  const priced = (from: readonly PageLine[]) => from.filter((line) => AMOUNT.test(line.text));
  for (const { heading, topic, within, lines: held } of sections) {
    if (heading === undefined || topic === undefined || held.length === 0) continue;
    const own = HEADINGS.find(([, words]) => words.test(heading.text))?.[0];
    switch (topic) {
      case 'hours':
      case 'contact':
      case 'people':
      case 'policies':
        add(topic, 'info', heading.text, held);
        break;
      case 'question':
        // A heading under a question that asks nothing itself belongs to the page, not to the question.
        if (heading.text.endsWith('?')) add('question', 'faq', heading.text, held);
        break;
      case 'offer':
        if (own !== 'offer' || within) add('offer', 'offer', heading.text.replace(/:$/, ''), held);
        else {
          const named = held.filter((line) => line.kind === 'item' && /^[^:–—]{2,80}(:|\s[–—-])\s/.test(line.text));
          for (const line of named) {
            const [, title = '', body = ''] = /^([^:–—]{2,80}?)(?::|\s[–—-])\s+(.*)$/.exec(line.text) ?? [];
            add('offer', 'offer', title, [{ ...line, text: body }], line.text);
          }
          const rest = held.filter((line) => !named.includes(line));
          if (rest.length > 0) add('offer', 'offer', 'What the company offers', rest);
        }
        break;
      case 'price':
        add('price', 'info', own === 'price' ? TITLES.price : heading.text, priced(held));
        break;
      default:
        // A list of links under "About" is a menu.
        if (topic === 'company' && held.every((line) => line.kind === 'item')) break;
        if (!has(topic)) add(topic, 'info', TITLES[topic], held);
        else if (topic === 'company') add(topic, 'info', 'About the company', held);
    }
  }
  const prose = sections.flatMap(({ lines: held }) => held).filter((line) => line.kind === 'text');
  if (!has('company')) {
    const about = prose.find((line) => line.text.length >= 40);
    if (about !== undefined) add('company', 'info', TITLES.company, [about]);
  }
  for (const [topic, words] of SENTENCES) {
    if (topic !== 'audience' && topic !== 'start') continue;
    const said = has(topic) ? undefined : prose.find((line) => words.test(line.text));
    if (said !== undefined) add(topic, 'info', TITLES[topic], [said]);
  }

  const entries = DRAFT_TOPICS.flatMap((topic) =>
    found.filter((one) => one.topic === topic).slice(0, topic === 'offer' || topic === 'question' ? 8 : 2),
  )
    .slice(0, DRAFT_MAX_ENTRIES)
    .map((one, index) => ({ number: index + 1, ...one }));
  return { entries, leftOut: all.length - lines.length };
}

/** The list as it is kept, named after what it holds. */
export function draftOf(
  { entries, leftOut }: { entries: DraftEntry[]; leftOut: number },
  source: string,
  at: string,
): KnowledgeDraft {
  const id = createHash('sha256')
    .update(JSON.stringify([source, entries]), 'utf8')
    .digest('hex')
    .slice(0, 16);
  return { version: 1, id, source, created_at: at, left_out: leftOut, entries };
}
