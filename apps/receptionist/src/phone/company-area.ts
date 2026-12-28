// Where the company is, for the first look at phone numbers (PANT-3544): the area code of its own public phone
// number, else the town and state of its address, else only a country. Both are read from the public entries of the
// receptionist's knowledge, which a person approved; nothing is asked of the web and nothing is guessed from an
// address on the network. What is found only fills in a search the person can change.
import { type CountryCode, findPhoneNumbersInText } from 'libphonenumber-js';
import { areaCodeInfo, areaCodeOf, hasAreaCodes, REGION_WORDS, regionCode } from './area-codes.js';

export interface CompanyArea {
  country: string;
  /** What it was read from; null when nothing was found and the country is only the usual one. */
  from: 'phone' | 'address' | null;
  areaCode?: string;
  town?: string;
  /** The two-letter state or province. */
  region?: string;
}

export interface CompanyFact {
  title: string;
  body: string;
}

const DEFAULT_COUNTRY = 'US';
/** The most text looked at: a few hundred entries. */
const TEXT_MAX = 200_000;
const PLACE = new RegExp(
  `(?:^|[,\\n;:]|\\b(?:in|at|near|of)\\s)\\s*(\\p{Lu}[\\p{L}.'’-]*(?:[ -]\\p{Lu}[\\p{L}.'’-]*){0,3}),\\s*(${REGION_WORDS.join('|')})\\b\\.?(?:,?\\s+(\\d{5}(?:-\\d{4})?|[A-Z]\\d[A-Z] ?\\d[A-Z]\\d)\\b)?`,
  'gu',
);
/** A town and state on their own could be anything; beside one of these words they say where the company is. */
const WHERE = /\b(address|office|offices|located|location|based|headquarter\w*|visit us|find us|studio|shop|store)\b/i;

function addressIn(
  facts: readonly CompanyFact[],
): Required<Pick<CompanyArea, 'country' | 'town' | 'region'>> | undefined {
  for (const { title, body } of facts) {
    const text = `${title}\n${body}`;
    for (const [, town = '', state = '', postal] of text.matchAll(PLACE)) {
      if (postal === undefined && !WHERE.test(text)) continue;
      for (const country of postal !== undefined && /^[A-Z]/.test(postal) ? ['CA'] : ['US', 'CA']) {
        const region = regionCode(country, state);
        if (region !== undefined) return { country, town, region };
      }
    }
  }
  return undefined;
}

export function companyArea(entries: readonly CompanyFact[]): CompanyArea {
  let left = TEXT_MAX;
  const facts = entries.filter(({ title, body }) => {
    left -= title.length + body.length;
    return left > 0;
  });
  const address = addressIn(facts);
  const home = (address?.country ?? DEFAULT_COUNTRY) as CountryCode;
  let country: string | undefined;
  for (const { title, body } of facts) {
    for (const { number } of findPhoneNumbersInText(`${title}\n${body}`, home)) {
      const code = areaCodeOf(number.number);
      const info = code === undefined ? undefined : areaCodeInfo(code);
      if (code !== undefined && info !== undefined) {
        const near = address !== undefined && info.regions.includes(address.region);
        const [region] = info.regions;
        return {
          from: 'phone',
          areaCode: code,
          country: info.country,
          ...(near
            ? { town: address.town, region: address.region }
            : info.regions.length === 1 && region !== undefined
              ? { region }
              : {}),
        };
      }
      // A toll free number, or one of a country without such area codes: it still names the country.
      if (number.country !== undefined && !hasAreaCodes(number.country)) country ??= number.country;
    }
  }
  if (address !== undefined) return { ...address, from: 'address' };
  return { country: country ?? DEFAULT_COUNTRY, from: country === undefined ? null : 'phone' };
}
