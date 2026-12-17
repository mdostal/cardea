// The short name for commands (the slug), suggested from the name callers hear (PANT-2741). Nineteen
// simulated personas, twenty-four in the rerun, stopped at the identity step to type their business
// name again in lowercase with dashes (persona simulation, f03). Setup now fills it in from the name;
// the person may change it, and a script still has to give it (the suggestion is never an answer).
import { parseSlug, RESERVED_SLUGS, SLUG_MAX_LENGTH } from '../store/slug.js';

/** The highest number tried after a taken short name ("example-tax-desk-2", "-3", ...). */
const MAX_SUFFIX = 999;

/** Cuts `text` to `max` characters without leaving a "-" at its end. */
function cut(text: string, max: number): string {
  return text.slice(0, max).replace(/-+$/, '');
}

/**
 * The short name a name reads as: letters without their accents, in lowercase, every other run of
 * characters a single "-", at most 32 characters. Undefined when nothing usable is left (a name
 * written only in another script, or only punctuation).
 */
export function shortNameFrom(name: string): string | undefined {
  const base = name
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '');
  const slug = cut(base, SLUG_MAX_LENGTH);
  return slug === '' || !parseSlug(slug).ok ? undefined : slug;
}

/**
 * The first free short name from `base`: `base` itself, else `base-2`, `base-3` and so on, cut so the
 * number still fits. A reserved name counts as taken. Undefined when every number up to 999 is taken.
 */
export function freeShortName(base: string, taken: Iterable<string>): string | undefined {
  const used = new Set([...taken, ...RESERVED_SLUGS]);
  const usable = (candidate: string) => !used.has(candidate) && parseSlug(candidate).ok;
  if (usable(base)) return base;
  for (let n = 2; n <= MAX_SUFFIX; n += 1) {
    const suffix = `-${n}`;
    const candidate = `${cut(base, SLUG_MAX_LENGTH - suffix.length)}${suffix}`;
    if (usable(candidate)) return candidate;
  }
  return undefined;
}

/** The short name to suggest for `name`, clear of the receptionists in `taken`; undefined for none. */
export function suggestShortName(name: unknown, taken: Iterable<string> = []): string | undefined {
  if (typeof name !== 'string') return undefined;
  const base = shortNameFrom(name);
  return base === undefined ? undefined : freeShortName(base, taken);
}
