// The invitation parser (j3-invite-parser, plan section 4.8). An invitation is
// written by a stranger; this is where its text stops. In: the structured
// conference entries, the location and the description of a calendar event.
// Out: a closed structure with the platform, a recognised link, a dial-in number
// the number policy allows with its digits, or a reason there is none. No text
// of the invitation is in the result, nothing is fetched and no model reads it.
//
// - Input is cut at INVITE_CAPS before anything else looks at it.
// - An HTML description is reduced to plain text by a forward scanner: nothing
//   is run or loaded, the content of script, style and similar elements is
//   dropped, an element's `href` is kept as text so a link in it is found.
// - Ways in are tried in a fixed order: structured entries, then the location,
//   then the description, each in text order. The first recognised link wins;
//   the first dial-in number the policy allows wins.
import { z } from 'zod';
import { DIGITS_SHAPE, type DialIn, dialInFromEntry, findDialIns } from './dial-in.js';
import { findLinks, type InvitePlatform, type RecognisedLink, recogniseLink } from './links.js';
import { allowed } from './number-policy.js';

/** The documented input caps, in characters (entries: a count). */
export const INVITE_CAPS = Object.freeze({
  description: 100_000,
  location: 2_000,
  entries: 16,
  entryValue: 2_048,
  entryDigits: 128,
});

/** A structured conference entry, where the calendar adapter has one (plan section 4.5). */
export interface ConferenceEntry {
  kind: 'link' | 'phone';
  value: string;
  digits?: string;
}

/** The parts of a calendar event the parser reads; all of it is untrusted text. */
export interface InviteInput {
  conference?: readonly ConferenceEntry[];
  location?: string;
  description?: string;
}

export interface InviteOptions {
  /** Countries a dial-in number may be in (ISO 3166 alpha-2). */
  allowedCountries: readonly string[];
}

/** Why there is no way in; names from the join policy's reasons (j3-meetings-store-policy-ops). */
export const INVITE_REASONS = ['no_way_in', 'number_not_allowed'] as const;

const PLATFORMS = ['zoom', 'google_meet', 'teams', 'webex', 'unknown'] as const satisfies readonly InvitePlatform[];

/** The parser's result: closed, with no free text field. */
export const InviteResultSchema = z.strictObject({
  platform: z.enum(PLATFORMS),
  link: z
    .string()
    .max(2048)
    .refine((value) => value.startsWith('https://'))
    .optional(),
  dialIn: z
    .strictObject({
      e164: z.string().regex(/^\+[1-9]\d{6,14}$/),
      digits: z.string().regex(DIGITS_SHAPE),
    })
    .optional(),
  reason: z.enum(INVITE_REASONS).optional(),
});
export type InviteResult = z.infer<typeof InviteResultSchema>;

/** `text` cut to `cap` characters; anything that is not a string is empty. */
function capped(text: unknown, cap: number): string {
  return typeof text === 'string' ? text.slice(0, cap) : '';
}

// Elements whose content is never text for a reader.
const DROPPED = new Set(['script', 'style', 'noscript', 'template', 'iframe', 'object', 'svg', 'head']);
// Elements that end a line.
const BLOCK = new Set([
  'br',
  'p',
  'div',
  'li',
  'tr',
  'td',
  'table',
  'ul',
  'ol',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'blockquote',
  'pre',
]);
const TAG_NAME = /^\/?([a-z][a-z0-9]{0,15})(?=[\s/>]|$)/i;
const HREF = /\bhref\s{0,8}=\s{0,8}(?:"([^"]{0,2048})"|'([^']{0,2048})'|([^\s"'>]{1,2048}))/i;
const CLOSE_TAG = /<\/([a-z][a-z0-9]{0,15})/gi;
const ENTITY = /&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,8});/gi;
const NAMED: Readonly<Record<string, string>> = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
});

function decodeEntities(text: string): string {
  return text.replace(ENTITY, (whole, ref: string) => {
    const lower = ref.toLowerCase();
    if (lower.startsWith('#')) {
      const code = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '';
    }
    return NAMED[lower] ?? whole;
  });
}

/** The end of the element named `name` that starts at or after `from`, or -1. */
function closeOf(html: string, name: string, from: number): number {
  CLOSE_TAG.lastIndex = from;
  for (let match = CLOSE_TAG.exec(html); match !== null; match = CLOSE_TAG.exec(html)) {
    if (match[1]?.toLowerCase() === name) {
      const gt = html.indexOf('>', match.index);
      return gt < 0 ? html.length : gt + 1;
    }
  }
  return -1;
}

/**
 * Plain text of an HTML description, in one forward pass: tags removed, block
 * elements ending a line, `href` values kept as text, the content of script,
 * style and similar elements and of comments dropped, entities decoded last.
 */
export function htmlToText(html: string): string {
  let out = '';
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    const gt = html.indexOf('>', lt + 1);
    if (gt < 0) {
      out += html.slice(lt);
      break;
    }
    // "a < b <p>": only the last `<` before `>` can open a tag.
    const lastLt = html.lastIndexOf('<', gt);
    if (lastLt > lt) {
      out += html.slice(lt, lastLt);
      i = lastLt;
      continue;
    }
    const body = html.slice(lt + 1, gt);
    i = gt + 1;
    const name = TAG_NAME.exec(body)?.[1]?.toLowerCase();
    if (name === undefined) {
      // `<https://...>` is an address written in angle brackets; `<!DOCTYPE>` and the like are dropped.
      out += /^[a-z]{3,6}:/i.test(body) ? ` ${body} ` : body.startsWith('!') || body.startsWith('?') ? '' : `<${body}>`;
      continue;
    }
    if (DROPPED.has(name) && !body.startsWith('/')) {
      const end = closeOf(html, name, gt + 1);
      if (end < 0) break;
      i = end;
      out += ' ';
      continue;
    }
    const href = HREF.exec(body);
    const value = href ? (href[1] ?? href[2] ?? href[3]) : undefined;
    if (value !== undefined) out += ` ${value} `;
    if (BLOCK.has(name)) out += '\n';
  }
  return decodeEntities(out);
}

/** Plain text of an invitation field: HTML reduced when it looks like HTML. */
function plain(text: string): string {
  return text.includes('<') || text.includes('&') ? htmlToText(text) : text;
}

/**
 * Parses an invitation into its ways in. Deterministic: the same input gives
 * the same result. Never throws on any input shape and never fetches anything.
 */
export function parseInvite(input: InviteInput, options: InviteOptions): InviteResult {
  const entries = Array.isArray(input?.conference) ? input.conference.slice(0, INVITE_CAPS.entries) : [];
  const location = plain(capped(input?.location, INVITE_CAPS.location));
  const description = plain(capped(input?.description, INVITE_CAPS.description));

  const links: RecognisedLink[] = [];
  for (const entry of entries) {
    if (entry?.kind !== 'link') continue;
    const link = recogniseLink(capped(entry.value, INVITE_CAPS.entryValue));
    if (link) links.push(link);
  }
  links.push(...findLinks(location), ...findLinks(description));
  const link = links[0];
  const platform: InvitePlatform = link?.platform ?? 'unknown';

  const dialIns: DialIn[] = [];
  for (const entry of entries) {
    if (entry?.kind !== 'phone') continue;
    const digits = typeof entry.digits === 'string' ? capped(entry.digits, INVITE_CAPS.entryDigits) : undefined;
    const dialIn = dialInFromEntry(capped(entry.value, INVITE_CAPS.entryValue), digits, platform);
    if (dialIn) dialIns.push(dialIn);
  }
  dialIns.push(...findDialIns(location, platform), ...findDialIns(description, platform));
  const countries = Array.isArray(options?.allowedCountries) ? options.allowedCountries : [];
  const dialIn = dialIns.find((candidate) => allowed(candidate.e164, countries).allowed);

  const result: InviteResult = { platform };
  if (link) result.link = link.link;
  if (dialIn) result.dialIn = { e164: dialIn.e164, digits: dialIn.digits };
  if (!link && !dialIn) result.reason = dialIns.length > 0 ? 'number_not_allowed' : 'no_way_in';
  return InviteResultSchema.parse(result);
}
