// Reads the important pages of one site (PANT-3520): its home page, then what the sitemap and the pages' own links
// name, best first, at most 40. Every address, and every address a redirect names, goes through the checks of
// page.ts (public https only, size and time limits, never a private network), stays on the same site, and is asked
// of the site's robots.txt first. Pages are data: links are followed only as addresses, nothing else in them is.
import { isPublicHttps, publicGet } from '../net/public-get.js';
import { followed, type Get, type PageFormat, pageName, readableText } from './page.js';
import { attribute, decodeEntities, PAGE_MAX_CHARS, tagEnd } from './page-lines.js';
import { type FoundLook, LOGO_MAX_BYTES, logoImage, lookOf } from './site-look.js';
import { ALLOW_ALL, ALLOW_NONE, parseRobots, type Robots } from './site-robots.js';

export const SITE_MAX_PAGES = 40;
/** A site that answers slowly is left after this, with what was read until then. */
export const SITE_MAX_MS = 5 * 60_000;
const SITEMAPS_MAX = 6;
const ADDRESSES_MAX = 5000;
const LINKS_PER_PAGE = 1000;
const ROBOTS_MAX_BYTES = 512 * 1024;

export type SitePageState = 'read' | 'empty' | 'not_allowed' | 'not_read';
export interface SitePage {
  /** The address the page ended at, without its query. */
  url: string;
  state: SitePageState;
  text?: string;
  format?: PageFormat;
  home: boolean;
}

export type SiteEnd = 'done' | 'stopped' | 'too_slow' | 'failed';
export interface SiteReadResult {
  end: SiteEnd;
  /** Fixed text, only for `failed`. */
  reason?: string;
}

export interface SiteReadDeps {
  get?: Get;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Asked before every request; false ends the reading. */
  going(): Promise<boolean>;
  /** Told of every page as it is read. */
  page(page: SitePage): Promise<void>;
  /** Told once what the home page shows of the company's look; its logo is fetched under the same rules. */
  look?(looks: FoundLook[]): Promise<void>;
  /** Reads the first page only, and tells which pages of the site are worth reading next, best first. */
  onePage?: { sitemap: boolean; next(links: URL[]): void };
}

/** The address a person typed: `example.com` and `http://example.com` mean the https site. */
export function siteAddress(typed: string): string {
  const text = typed.trim();
  if (/^http:\/\//i.test(text)) return `https://${text.slice(7)}`;
  return /^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^/:]+\.[^/:]+:\d+/.test(text) ? text : `https://${text}`;
}

const bare = (host: string): string => host.toLowerCase().replace(/^www\./, '');
const keyOf = (url: URL): string =>
  `${bare(url.hostname)}${url.pathname.replace(/\/(index|default|home)\.(html?|php|aspx?)$/i, '/').replace(/\/+$/, '')}`;

const NOT_A_PAGE =
  /\.(pdf|jpe?g|png|gif|webp|svg|ico|avif|css|js|mjs|json|xml|rss|atom|zip|gz|mp[34]|webm|mov|wav|ics|vcf|docx?|xlsx?|pptx?|woff2?|ttf)$/i;
const SKIPPED =
  /(^|\/)(wp-(admin|json|login|content|includes)|cdn-cgi|cart|basket|checkout|log-?in|sign-?(in|up)|register|(my-)?account|search|feed|tags?|categor(y|ies)|author|page\/\d+)([/.]|$)/i;
/** What a caller asks about, the most useful first. */
const WANTED: readonly [number, RegExp][] = [
  [100, /\b(services?|what-we-do|offers?|offerings?|products?|solutions|treatments|menu|packages)\b/],
  [98, /\b(pric(e|es|ing)|rates|fees|costs?|plans|tariffs?)\b/],
  [96, /\b(faqs?|questions|help|support)\b/],
  [94, /\b(contact(-us)?|find-us|directions|locations?|visit(-us)?)\b/],
  [92, /\b(hours|opening(-times|-hours)?)\b/],
  [90, /\b(about(-us)?|who-we-are|our-story|company)\b/],
  [80, /\b(team|our-team|people|staff)\b/],
  [
    70,
    /\b(cancell?ations?|refunds?|returns?|shipping|delivery|warranty|guarantee|booking-policy|polic(y|ies)|terms(-.*)?)\b/,
  ],
  [4, /\b(blog|news|articles?|posts?|events?|press|privacy(-.*)?|cookies?(-.*)?|legal)\b|\/(19|20)\d\d\//],
];

/** How much a page is wanted, from its address and the words of the link to it. */
export function wantedScore(url: URL, words = ''): number {
  const depth = url.pathname.split('/').filter((part) => part !== '').length;
  let path: string;
  try {
    path = decodeURIComponent(url.pathname).toLowerCase();
  } catch {
    path = url.pathname.toLowerCase();
  }
  const text = words.toLowerCase().replace(/\s+/g, '-').slice(0, 60);
  const low = WANTED.at(-1)?.[1].test(path) === true;
  const found = low ? 4 : (WANTED.find(([, wanted]) => wanted.test(path) || wanted.test(text))?.[0] ?? 40);
  // A page under another one waits until every first-level page had its turn.
  return (depth > 1 && found > 40 ? found / 2 : found) - depth;
}

/** The addresses a page links to, with the words of each link. No script runs and no form is read. */
export function linksIn(html: string): { href: string; words: string }[] {
  const out: { href: string; words: string }[] = [];
  const text = html.slice(0, PAGE_MAX_CHARS);
  const opening = /<a\s/gi;
  for (let found = opening.exec(text); found !== null && out.length < LINKS_PER_PAGE; found = opening.exec(text)) {
    const end = tagEnd(text, found.index);
    const href = attribute(text.slice(found.index, Math.min(end, found.index + 4000)), 'href');
    if (href !== undefined && href !== '') {
      const words = text.slice(end + 1, end + 300).split(/<\/a/i)[0] ?? '';
      out.push({ href: decodeEntities(href.trim()), words: decodeEntities(words.replace(/<[^>]*>?/g, ' ')).trim() });
    }
    opening.lastIndex = Math.max(end, found.index + 1);
  }
  return out;
}

const NO_ANSWER =
  'The website did not answer, or its rules for readers (robots.txt) could not be read. Check the address and try again, or add a file or some text instead.';
const NOT_PUBLIC =
  'Only a public website can be read: an https address by name, with no password and no port of its own.';
const ELSEWHERE = 'That address leads to another website. Enter the address it ends at.';
const NOT_ALLOWED =
  'The website asks readers like Cardea to stay out (robots.txt), so it was not read. Add a file or some text instead.';

export async function readSite(typed: string, deps: SiteReadDeps): Promise<SiteReadResult> {
  const { get = publicGet, now = Date.now, going, page } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const until = now() + SITE_MAX_MS;
  let start: URL;
  try {
    start = new URL(siteAddress(typed));
  } catch {
    return { end: 'failed', reason: NOT_PUBLIC };
  }
  if (!isPublicHttps(start) || start.port !== '') return { end: 'failed', reason: NOT_PUBLIC };
  start.search = '';
  start.hash = '';
  const site = bare(start.hostname);
  const onSite = (url: URL): boolean => bare(url.hostname) === site;

  const robots = new Map<string, Promise<Robots>>();
  let leftSite = false;
  const rulesOf = (host: string): Promise<Robots> => {
    const known = robots.get(host);
    if (known !== undefined) return known;
    const reading = (async () => {
      const got = await followed(`https://${host}/robots.txt`, get, {
        accept: 'text/plain',
        limit: ROBOTS_MAX_BYTES,
        allow: onSite,
      });
      if (got.ok) return parseRobots(got.answer.body.toString('utf8'));
      // No file means no rules; a server that fails to answer may have some.
      return got.why === 'not_read' || got.why === 'not_public' ? ALLOW_NONE : ALLOW_ALL;
    })();
    robots.set(host, reading);
    return reading;
  };
  const allow = async (url: URL): Promise<boolean> => {
    if (!onSite(url)) {
      leftSite = true;
      return false;
    }
    return (await rulesOf(url.hostname)).allows(url);
  };

  const seen = new Set<string>();
  const waiting = new Map<string, { url: URL; score: number }>();
  const offer = (address: string, base: URL, words = ''): void => {
    let url: URL;
    try {
      url = new URL(address, base);
    } catch {
      return;
    }
    // An address that needs a query is left: the query is never kept, and it may hold a token.
    if (!onSite(url) || url.search !== '') return;
    if (url.protocol === 'http:') url.protocol = 'https:';
    if (url.protocol !== 'https:' || NOT_A_PAGE.test(url.pathname) || SKIPPED.test(url.pathname)) return;
    url.hash = '';
    const key = keyOf(url);
    if (seen.has(key)) return;
    const score = wantedScore(url, words);
    const before = waiting.get(key);
    if (before === undefined ? waiting.size < ADDRESSES_MAX : before.score < score) waiting.set(key, { url, score });
  };

  let pages = 0;
  /** Reads one page and tells of it; the address it ended at, when it was read. */
  const read = async (url: URL, home: boolean): Promise<URL | undefined> => {
    pages += 1;
    seen.add(keyOf(url));
    waiting.delete(keyOf(url));
    const got = await followed(url.href, get, { accept: 'text/html, text/plain', allow });
    if (!got.ok) {
      const state = got.why === 'not_allowed' ? 'not_allowed' : 'not_read';
      await page({ url: pageName(url.href), state, home });
      return undefined;
    }
    const key = keyOf(got.url);
    // Two addresses that end at one page are one page.
    if (key !== keyOf(url) && seen.has(key)) return undefined;
    seen.add(key);
    waiting.delete(key);
    const content = readableText(got.answer);
    const name = pageName(got.url.href);
    if (content === undefined) {
      await page({ url: name, state: 'empty', home });
      return undefined;
    }
    if (home && content.format === 'html' && deps.look !== undefined) {
      const { looks, logo } = lookOf(content.text, got.url);
      if (logo !== undefined && onSite(logo) && (await going())) {
        const image = await followed(logo.href, get, {
          accept: 'image/png, image/jpeg, image/webp',
          limit: LOGO_MAX_BYTES,
          allow,
        });
        const data = image.ok ? logoImage(image.answer.body) : undefined;
        if (data !== undefined) looks.push({ field: 'logo', value: pageName(logo.href), image: data });
      }
      await deps.look(looks);
    }
    if (content.format === 'html') for (const { href, words } of linksIn(content.text)) offer(href, got.url, words);
    await page({ url: name, state: 'read', home, ...content });
    return got.url;
  };

  if (!(await going())) return { end: 'stopped' };
  const rules = await rulesOf(start.hostname);
  const first = await read(start, true);
  if (first === undefined) {
    if (leftSite) return { end: 'failed', reason: ELSEWHERE };
    if (rules === ALLOW_NONE) return { end: 'failed', reason: NO_ANSWER };
    if (!rules.allows(start)) return { end: 'failed', reason: NOT_ALLOWED };
    return { end: 'failed', reason: NO_ANSWER };
  }
  // A person who typed a page deeper in the site means the site.
  if (first.pathname !== '/') offer('/', first, 'services');

  const sitemaps = [...(await rulesOf(first.hostname)).sitemaps, '/sitemap.xml'];
  const sitemapsSeen = new Set<string>();
  while (deps.onePage?.sitemap !== false && sitemaps.length > 0 && sitemapsSeen.size < SITEMAPS_MAX && now() < until) {
    let at: string;
    try {
      at = new URL(sitemaps.shift() as string, first).href;
    } catch {
      continue;
    }
    if (sitemapsSeen.has(at)) continue;
    sitemapsSeen.add(at);
    if (!(await going())) return { end: 'stopped' };
    const got = await followed(at, get, { accept: 'application/xml, text/xml', allow });
    if (!got.ok) continue;
    const xml = got.answer.body.toString('utf8');
    const nested = /<sitemapindex\b/i.test(xml.slice(0, 5000));
    let taken = 0;
    for (const [, address = ''] of xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\s\]]{1,2000})/gi)) {
      if (taken >= ADDRESSES_MAX) break;
      taken += 1;
      if (nested) sitemaps.push(decodeEntities(address));
      else offer(decodeEntities(address), first);
    }
  }

  if (deps.onePage !== undefined) {
    const best = [...waiting.values()].sort((a, b) => b.score - a.score);
    const allowed: URL[] = [];
    for (const { url } of best) if ((await rulesOf(url.hostname)).allows(url)) allowed.push(url);
    deps.onePage.next(allowed);
    return { end: 'done' };
  }

  while (pages < SITE_MAX_PAGES && waiting.size > 0) {
    if (now() >= until) return { end: 'too_slow' };
    let best: { url: URL; score: number } | undefined;
    for (const one of waiting.values()) if (best === undefined || one.score > best.score) best = one;
    if (best === undefined) break;
    const { delayMs } = await rulesOf(best.url.hostname);
    if (delayMs > 0) await sleep(delayMs);
    if (!(await going())) return { end: 'stopped' };
    await read(best.url, false);
  }
  return { end: 'done' };
}
