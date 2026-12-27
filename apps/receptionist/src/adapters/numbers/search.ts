// What every phone company's number search shares (PANT-3544): one check of the question against the filters the
// adapter declares, and pages for the companies whose search has a size but no page.
import {
  NUMBERS_SEARCH_CAP,
  type NumberFilters,
  type NumberOffer,
  type NumberPage,
  type NumberQuery,
  NumbersError,
} from '../../contracts/numbers.js';

export interface CheckedQuery extends Omit<NumberQuery, 'contains'> {
  /** Digits anywhere in the number. */
  digits?: string;
  /** The start of the whole number, with its `+`. */
  exact?: string;
}

/** The question in one spelling, or a refusal that names what `company` cannot search by. No carrier call. */
export function checkedQuery(
  company: string,
  filters: (country: string) => NumberFilters,
  { contains, ...q }: NumberQuery,
): CheckedQuery {
  const refuse = (message: string): never => {
    throw new NumbersError('invalid', message);
  };
  const country = q.country.toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) refuse('The country must be a two-letter ISO code, like US.');
  if (q.areaCode !== undefined && !/^\d{2,5}$/.test(q.areaCode)) refuse('The area code must be 2 to 5 digits.');
  if (contains !== undefined && !/^\+?\d{1,15}$/.test(contains)) refuse('Use digits only for the numbers to look for.');
  if (q.region !== undefined && !/^[A-Z]{2}$/.test(q.region)) refuse('The state must be two letters, like IL.');
  if (q.town !== undefined && !/^[\p{L}\p{M}\p{N} .,'’()/-]{1,60}$/u.test(q.town)) refuse('That is not a town’s name.');
  if (q.from !== undefined && !/^\d{1,4}(\.\d{1,6})?$/.test(q.from)) refuse('Start the search again.');
  const can = filters(country);
  const cannot = [
    q.areaCode !== undefined && !can.areaCode && 'area code',
    q.town !== undefined && !can.town && 'town',
    q.region !== undefined && !can.region && 'state',
    contains !== undefined && !can.digits && 'digits',
    q.tollFree === true && !can.tollFree && 'toll free',
  ].filter((one) => one !== false);
  if (cannot.length > 0) refuse(`${company} cannot search by ${cannot.join(' or ')} in ${country}.`);
  if (q.town !== undefined && can.townNeedsRegion && q.region === undefined) {
    refuse(`${company} finds a town only together with its state.`);
  }
  return {
    ...q,
    country,
    limit: Math.min(NUMBERS_SEARCH_CAP, Math.max(1, Math.floor(q.limit) || 1)),
    ...(contains === undefined ? {} : contains.startsWith('+') ? { exact: contains } : { digits: contains }),
  };
}

/** The most numbers one search walks through at a company without pages. */
export const LOOK_THROUGH = 200;

/**
 * A page out of a search that takes only a size: it asks for everything up to the end of this page and one more.
 * With `keep`, a filter the company does not have itself, it asks for the most at once.
 */
export async function pageBySize(
  q: CheckedQuery,
  ask: (size: number) => Promise<NumberOffer[]>,
  opts: { most?: number; keep?: ((offer: NumberOffer) => boolean) | undefined } = {},
): Promise<NumberPage> {
  const most = opts.most ?? LOOK_THROUGH;
  const start = Number(q.from ?? 0);
  const found = await ask(opts.keep === undefined ? Math.min(most, start + q.limit + 1) : most);
  const kept = opts.keep === undefined ? found : found.filter(opts.keep);
  const end = start + q.limit;
  return { offers: kept.slice(start, end), ...(kept.length > end ? { next: String(end) } : {}) };
}
