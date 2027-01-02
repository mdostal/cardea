// What a site's robots.txt lets this reader open (PANT-3520, RFC 9309). The file is data from outside: it can
// only take pages away and name a sitemap, never add an address the reader may not reach.

import { withoutByteOrderMark } from '../text/hidden.js';
import { READER_NAME } from './page.js';

const LINES_MAX = 5000;
const RULES_MAX = 1000;
const PATTERN_MAX = 500;
/** A site may ask for more time between two pages than this; nobody waits longer. */
export const CRAWL_DELAY_MAX_MS = 5000;

export interface Robots {
  allows(url: URL): boolean;
  /** The time the site asks for between two pages, capped. */
  readonly delayMs: number;
  /** The sitemaps it names, as written. */
  readonly sitemaps: readonly string[];
}

interface Rule {
  allow: boolean;
  pattern: string;
}
interface Group {
  agents: string[];
  rules: Rule[];
  delayMs: number;
}

/** `*` stands for anything and a last `$` for the end, as robots.txt writes them. No regular expression is built. */
export function matchesPattern(path: string, pattern: string): boolean {
  const toEnd = pattern.endsWith('$');
  const parts = (toEnd ? pattern.slice(0, -1) : pattern).split('*');
  const [first = '', ...rest] = parts;
  if (!path.startsWith(first)) return false;
  let at = first.length;
  if (rest.length === 0) return !toEnd || at === path.length;
  for (const [index, part] of rest.entries()) {
    if (toEnd && index === rest.length - 1) return path.length - part.length >= at && path.endsWith(part);
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return true;
}

/** Everything may be read: the site has no robots.txt. */
export const ALLOW_ALL: Robots = Object.freeze({ allows: () => true, delayMs: 0, sitemaps: Object.freeze([]) });
/** Nothing may be read: the site has rules and they could not be read. */
export const ALLOW_NONE: Robots = Object.freeze({ allows: () => false, delayMs: 0, sitemaps: Object.freeze([]) });

export function parseRobots(text: string, name: string = READER_NAME): Robots {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let open: Group | undefined;
  let naming = false;
  let count = 0;
  for (const raw of text.split(/\r\n|\r|\n/).slice(0, LINES_MAX)) {
    const line = withoutByteOrderMark(raw).replace(/#.*$/, '');
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === 'sitemap') {
      if (sitemaps.length < 10) sitemaps.push(value.slice(0, 2000));
    } else if (field === 'user-agent') {
      if (open === undefined || !naming) {
        open = { agents: [], rules: [], delayMs: 0 };
        groups.push(open);
      }
      open.agents.push(value.toLowerCase());
      naming = true;
    } else if (open !== undefined) {
      if (field === 'allow' || field === 'disallow') {
        // A disallow with nothing after it forbids nothing. A rule too long to keep whole forbids what it can.
        if (value !== '' && count < RULES_MAX) {
          open.rules.push({ allow: field === 'allow', pattern: value.slice(0, PATTERN_MAX) });
          count += 1;
        }
        naming = false;
      } else if (field === 'crawl-delay') {
        const seconds = Number(value);
        if (Number.isFinite(seconds) && seconds > 0) open.delayMs = Math.min(CRAWL_DELAY_MAX_MS, seconds * 1000);
        naming = false;
      }
    }
  }
  const own = groups.filter(({ agents }) => agents.includes(name.toLowerCase()));
  const mine = own.length > 0 ? own : groups.filter(({ agents }) => agents.includes('*'));
  const rules = mine.flatMap((group) => group.rules);
  return {
    sitemaps,
    delayMs: Math.max(0, ...mine.map((group) => group.delayMs)),
    allows(url) {
      const path = `${url.pathname}${url.search}`;
      let best: Rule | undefined;
      for (const rule of rules) {
        if (!matchesPattern(path, rule.pattern)) continue;
        // The longest rule wins; between two of one length, the one that allows.
        const longer = rule.pattern.length - (best?.pattern.length ?? -1);
        if (longer > 0 || (longer === 0 && rule.allow)) best = rule;
      }
      return best?.allow ?? true;
    },
  };
}
