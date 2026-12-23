// Turns a page or a text file into numbered lines of plain text (PANT-3284). It reads text and nothing
// else: no script runs, no link is followed, no style is applied. One pass over the input.
import type { PageFormat } from './page.js';

/** The most text read from one page, in characters. */
export const PAGE_MAX_CHARS = 2_000_000;
const LINES_MAX = 5000;
const LINE_MAX = 1200;

export interface PageLine {
  /** `heading` starts a section; `summary` is the page's own description of itself. */
  kind: 'heading' | 'text' | 'item' | 'summary';
  /** The depth of a heading, 1 to 6; 0 for anything else. */
  level: number;
  text: string;
  /** Where it stands: the line of the file, or the line of the page's source. */
  line: number;
}

/** One line without control, direction or invisible characters, which could hide what a person approves. */
export function plainLine(text: string): string {
  return text
    .replace(/[\p{Cc}\p{Zs}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\p{Cf}/gu, '')
    .trim();
}

const NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·',
  euro: '€',
  pound: '£',
  yen: '¥',
  copy: '©',
  reg: '®',
  trade: '™',
};

const decodeEntities = (text: string): string =>
  text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (whole, decimal, hex, name) => {
    if (name !== undefined) return NAMED[name.toLowerCase()] ?? whole;
    const code = decimal !== undefined ? Number(decimal) : Number.parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ';
  });

/** Elements whose text is not text of the page. */
const RAW = new Set(['script', 'style', 'noscript', 'template', 'svg', 'textarea', 'iframe', 'title', 'select']);
/** Parts of a page that are not about the company: menus, forms, the small print at the end. */
const ASIDE = new Set(['nav', 'footer', 'form', 'button', 'dialog']);
const INLINE = new Set(
  'a abbr b bdi bdo cite code em i kbd mark q s small span strong sub sup time u wbr font label'.split(' '),
);

/** The end of a tag that opens at `from`: a `>` inside a quoted attribute does not end it. */
function tagEnd(html: string, from: number): number {
  let quote = '';
  for (let at = from + 1; at < html.length; at += 1) {
    const char = html[at] as string;
    if (quote !== '') {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '>') return at;
  }
  return html.length;
}

const attribute = (tag: string, name: string): string | undefined => {
  const found = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return found?.[1] ?? found?.[2];
};

function htmlLines(html: string): PageLine[] {
  const out: PageLine[] = [];
  // ASCII only: lowering any other letter could change where the text stands.
  const lower = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  let at = 0;
  let line = 1;
  let counted = 0;
  const lineAt = (offset: number): number => {
    for (; counted < offset; counted += 1) if (html.charCodeAt(counted) === 10) line += 1;
    return line;
  };
  let aside = 0;
  let kind: PageLine['kind'] = 'text';
  let level = 0;
  let words: string[] = [];
  let began = 0;
  const flush = (): void => {
    const text = plainLine(decodeEntities(words.join('')));
    words = [];
    if (text !== '' && out.length < LINES_MAX) out.push({ kind, level, text: text.slice(0, LINE_MAX), line: began });
  };
  const add = (text: string, offset: number): void => {
    if (aside > 0 || text === '') return;
    if (words.length === 0) {
      const lead = text.length - text.trimStart().length;
      if (lead === text.length) return;
      began = lineAt(offset + lead);
    }
    words.push(text);
  };

  while (at < html.length && out.length < LINES_MAX) {
    const open = html.indexOf('<', at);
    if (open < 0) {
      add(html.slice(at), at);
      break;
    }
    add(html.slice(at, open), at);
    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4);
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    const name = /^<\/?([a-z][a-z0-9-]{0,30})/i.exec(html.slice(open, open + 34))?.[1]?.toLowerCase();
    if (name === undefined && html[open + 1] !== '!' && html[open + 1] !== '?') {
      add('<', open);
      at = open + 1;
      continue;
    }
    const end = tagEnd(html, open);
    at = end + 1;
    if (name === undefined) continue;
    const closing = html[open + 1] === '/';
    if (!closing && RAW.has(name)) {
      const close = lower.indexOf(`</${name}`, at);
      at = close < 0 ? html.length : tagEnd(html, close) + 1;
      continue;
    }
    if (INLINE.has(name)) continue;
    flush();
    kind = 'text';
    level = 0;
    if (ASIDE.has(name)) aside = Math.max(0, aside + (closing ? -1 : 1));
    if (closing) continue;
    if (name === 'li' || name === 'dd') kind = 'item';
    else if (/^h[1-6]$/.test(name) || name === 'summary' || name === 'dt') {
      kind = 'heading';
      level = name[0] === 'h' ? Number(name[1]) : 6;
    } else if (name === 'meta') {
      const tag = html.slice(open, Math.min(end, open + 4000));
      if (attribute(tag, 'name')?.toLowerCase() === 'description') {
        const text = plainLine(decodeEntities(attribute(tag, 'content') ?? ''));
        if (text !== '') out.push({ kind: 'summary', level: 0, text: text.slice(0, LINE_MAX), line: lineAt(open) });
      }
    }
  }
  flush();
  return out;
}

/** Markdown marks that are about looks, taken off; a link keeps its words. */
const unmarked = (text: string): string =>
  text
    .replace(/!\[[^\]\n]{0,300}\]\([^)\n]{0,1000}\)/g, '')
    .replace(/\[([^\]\n]{1,300})\]\([^)\n]{0,1000}\)/g, '$1')
    .replace(/\*\*|__|`/g, '');

/** Plain text and markdown: a paragraph is one line, and a short line that ends in `:` or `?` is a heading. */
function textLines(text: string): PageLine[] {
  const out: PageLine[] = [];
  let paragraph: PageLine | undefined;
  let fenced = false;
  const rows = text.split(/\r\n|\r|\n/);
  let from = 0;
  if (rows[0]?.trim() === '---') {
    const end = rows.indexOf('---', 1);
    if (end > 0) from = end + 1;
  }
  for (let index = from; index < rows.length && out.length < LINES_MAX; index += 1) {
    const raw = (rows[index] as string).slice(0, 4000);
    if (/^\s{0,3}(```|~~~)/.test(raw)) {
      fenced = !fenced;
      paragraph = undefined;
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(raw);
    const item = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+(.*)$/.exec(raw);
    const words = plainLine(unmarked(heading?.[2] ?? item?.[1] ?? raw)).slice(0, LINE_MAX);
    if (fenced || words === '' || /^[-=*_#\s]+$/.test(words)) {
      paragraph = undefined;
      continue;
    }
    const at = { text: words, line: index + 1 };
    const alone = paragraph === undefined && words.length <= 100 && /[:?]$/.test(words);
    if (heading !== null) out.push({ kind: 'heading', level: heading[1]?.length ?? 1, ...at });
    else if (item !== null) out.push({ kind: 'item', level: 0, ...at });
    else if (alone) out.push({ kind: 'heading', level: 6, ...at });
    else if (paragraph !== undefined) {
      paragraph.text = `${paragraph.text} ${words}`.slice(0, LINE_MAX);
      continue;
    } else {
      paragraph = { kind: 'text', level: 0, ...at };
      out.push(paragraph);
      continue;
    }
    paragraph = undefined;
  }
  return out;
}

/** The lines of a page in reading order. */
export function pageLines(text: string, format: PageFormat): PageLine[] {
  const read = text.slice(0, PAGE_MAX_CHARS);
  return format === 'html' ? htmlLines(read) : textLines(read);
}
