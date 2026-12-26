// Looking for a phone number to choose (PANT-3544), the same for the page, the command line, the API and MCP. It
// starts near the company when nothing is asked, puts what was typed in one spelling, sorts the nearest first, and
// when a place has nothing it asks the phone company about the places around it. Only a search: it buys nothing.
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import {
  type NumberFilters,
  type NumberOffer,
  type NumberQuery,
  type NumbersAdapter,
  NumbersError,
} from '../contracts/numbers.js';
import {
  apart,
  areaCodeInfo,
  areaCodeOf,
  areaCodesOf,
  hasAreaCodes,
  nearestAreaCodes,
  regionCode,
} from './area-codes.js';
import type { CompanyArea } from './company-area.js';

/** What somebody asks for. Without a country and without any narrowing, the search starts near the company. */
export interface NumberSearch {
  country?: string | undefined;
  areaCode?: string | undefined;
  town?: string | undefined;
  /** A state or province: two letters, or its name. */
  region?: string | undefined;
  /** Digits the number should contain, or a word: letters are the digits they share a phone key with. */
  contains?: string | undefined;
  tollFree?: boolean | undefined;
  limit: number;
  /** `more` of the answer before, with the same question. */
  from?: string | undefined;
}

export interface ShownOffer extends NumberOffer {
  /** The number as people write it. */
  written: string;
  areaCode?: string;
}

/** A place near the one that had nothing, where the phone company does have numbers. */
export interface NearbyPlace {
  areaCode?: string;
  town?: string;
  region?: string;
}

export interface NumberLook {
  offers: ShownOffer[];
  /** Pass it as `from` for the next page. */
  more?: string;
  /** What this phone company can search by in the country that was searched. */
  filters: NumberFilters;
  /** What was searched, in one spelling. */
  asked: Omit<NumberQuery, 'limit' | 'from'>;
  /** Set when the search started near the company by itself: what that was read from. */
  near?: CompanyArea;
  /** Only when nothing was found. */
  nearby: NearbyPlace[];
}

const KEYS = ['abc', 'def', 'ghi', 'jkl', 'mno', 'pqrs', 'tuv', 'wxyz'];
/** How many places around one without numbers are asked about, how many at a time, and how many are offered. */
const ASK_AROUND = 9;
const AT_ONCE = 3;
const OFFERED = 5;

/** What to look for as digits: HELLO is 43556. A leading `+` stays, and spaces, dots and dashes go. */
export function keypadDigits(text: string): string {
  return [...text.trim().toLowerCase()]
    .map((char) => {
      const key = KEYS.findIndex((letters) => letters.includes(char));
      return key < 0 ? (/[\s().-]/.test(char) ? '' : char) : String(key + 2);
    })
    .join('');
}

/** The number as people write it where it belongs. */
export function writtenNumber(e164: string): string {
  const number = parsePhoneNumberFromString(e164);
  if (number === undefined) return e164;
  return number.countryCallingCode === '1' ? number.formatNational() : number.formatInternational();
}

/** Phone companies write towns in capitals: SAN FRANCISCO is San Francisco. */
const townName = (text: string) => {
  // Outside text: one line, no control or direction marks, and no longer than a town's name.
  const town = text
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
    .slice(0, 60);
  return town === town.toUpperCase()
    ? town.toLowerCase().replace(/(^|[\s.'’/-])\p{L}/gu, (at) => at.toUpperCase())
    : town;
};

const present = <T extends object>(given: T) =>
  Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined && value !== '')) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };

/** The company's own area as far as this phone company can search by it. */
function startNear(area: CompanyArea, can: NumberFilters): Pick<NumberQuery, 'areaCode' | 'town' | 'region'> {
  if (area.areaCode !== undefined && can.areaCode) return { areaCode: area.areaCode };
  if (area.region === undefined || !can.region) return {};
  return { region: area.region, ...(area.town !== undefined && can.town ? { town: area.town } : {}) };
}

/** Asks the phone company which places around the one without numbers have some. */
async function lookAround(
  numbers: NumbersAdapter,
  asked: NumberLook['asked'],
  area: CompanyArea,
): Promise<NearbyPlace[]> {
  if (asked.tollFree || (asked.areaCode === undefined && asked.town === undefined)) return [];
  const { country, contains } = asked;
  const digits = contains === undefined ? {} : { contains };
  if (!hasAreaCodes(country)) {
    // No area codes to go by: the towns of whatever the company has in the country.
    const { offers } = await numbers.search({ country, ...digits, limit: 20 });
    return [...new Set(offers.flatMap((offer) => (offer.locality ? [townName(offer.locality)] : [])))]
      .slice(0, OFFERED)
      .map((town) => ({ town }));
  }
  if (!numbers.filters(country).areaCode) return [];
  const same = area.country === country && (asked.region === undefined || area.region === asked.region);
  const own = same ? area.areaCode : undefined;
  const centre = asked.areaCode ?? own ?? areaCodesOf(asked.region ?? '')[0];
  if (centre === undefined || areaCodeInfo(centre) === undefined) return [];
  const around = nearestAreaCodes(centre);
  const state = asked.region === undefined ? [] : areaCodesOf(asked.region);
  // A town's own state first; the area code that was asked for itself is known to have nothing.
  const codes = asked.areaCode === undefined ? [centre, ...around] : around;
  codes.sort((a, b) => Number(state.includes(b)) - Number(state.includes(a)));
  const found: NearbyPlace[] = [];
  for (let at = 0; at < ASK_AROUND && found.length < OFFERED; at += AT_ONCE) {
    const answers = await Promise.all(
      codes.slice(at, at + AT_ONCE).map(async (areaCode) => {
        const [first] = (await numbers.search({ country, areaCode, ...digits, limit: 1 })).offers;
        if (first === undefined) return [];
        const region = first.region ?? areaCodeInfo(areaCode)?.regions[0];
        const town = first.locality === undefined ? undefined : townName(first.locality);
        return [present({ areaCode, town, region }) as NearbyPlace];
      }),
    );
    found.push(...answers.flat());
  }
  return found.slice(0, OFFERED);
}

export async function lookForNumbers(
  numbers: NumbersAdapter,
  search: NumberSearch,
  companyArea: () => Promise<CompanyArea>,
): Promise<NumberLook> {
  const { country: given, areaCode, town, contains, tollFree } = search;
  const area = await companyArea();
  const country = (given ?? area.country).toUpperCase();
  const filters = numbers.filters(country);
  let region = search.region?.trim() || undefined;
  if (region !== undefined && hasAreaCodes(country)) {
    region = regionCode(country, region);
    if (region === undefined) throw new NumbersError('invalid', 'Type the state as two letters, for example IL.');
  }
  const typed = present({ areaCode, town: town?.trim(), region, contains: contains && keypadDigits(contains) });
  const startsNear = given === undefined && Object.keys(typed).length === 0 && !tollFree;
  const asked: NumberLook['asked'] = {
    country,
    ...(startsNear ? startNear(area, filters) : typed),
    ...(tollFree ? { tollFree: true } : {}),
  };
  const page = await numbers.search({ ...asked, limit: search.limit, ...present({ from: search.from }) });
  const centre = asked.areaCode ?? area.areaCode;
  const offers = page.offers.map((offer): ShownOffer => {
    const code = areaCodeOf(offer.e164);
    return {
      ...offer,
      ...(offer.locality === undefined ? {} : { locality: townName(offer.locality) }),
      written: writtenNumber(offer.e164),
      ...(code === undefined ? {} : { areaCode: code }),
    };
  });
  // Nearest first: the company's own town, then by how far the area code lies. The rest keeps the company's order.
  const far = (offer: ShownOffer) =>
    area.town !== undefined && offer.locality?.toLowerCase() === area.town.toLowerCase() && offer.region === area.region
      ? -1
      : centre !== undefined && offer.areaCode !== undefined
        ? apart(centre, offer.areaCode)
        : Number.MAX_VALUE;
  offers.sort((a, b) => {
    const [x, y] = [far(a), far(b)];
    return x === y ? 0 : x < y ? -1 : 1;
  });
  const none = offers.length === 0 && page.next === undefined && search.from === undefined;
  return {
    offers,
    ...(page.next === undefined ? {} : { more: page.next }),
    filters,
    asked,
    ...(startsNear ? { near: area } : {}),
    nearby: none ? await lookAround(numbers, asked, area) : [],
  };
}

/** The offer of exactly this number now, or undefined when it is not on sale (any more). */
export async function offerNow(
  numbers: NumbersAdapter,
  country: string,
  e164: string,
): Promise<NumberOffer | undefined> {
  const free = /^\+1/.test(e164) ? [/^\+18(00|33|44|55|66|77|88)/.test(e164)] : [false, true];
  const kinds = free.filter((tollFree) => !tollFree || numbers.filters(country.toUpperCase()).tollFree);
  for (const tollFree of kinds) {
    const { offers } = await numbers.search({ country, contains: e164, limit: 10, ...(tollFree ? { tollFree } : {}) });
    const offer = offers.find((one) => one.e164 === e164);
    if (offer !== undefined) return offer;
  }
  return undefined;
}
