// How the wizard asks for a phone number (PANT-2746, persona findings f16 and the existing-numbers
// refusals): with an example in the operator's own country, and taking a number typed the way people
// at home write it. Ten of thirty simulated personas stopped at "international form", and seven were
// refused on the existing-numbers screen, most for a number typed without "+".
//
// The home country is the one the phone carrier searches in when it was given, otherwise the region of
// this machine's locale (the wizard runs on the operator's machine, D45). Every number is still stored
// in international form.
import type { Answers } from '@cardea/conversation';
import { type CountryCode, getExampleNumber, isSupportedCountry, parsePhoneNumberFromString } from 'libphonenumber-js';
import examples from 'libphonenumber-js/mobile/examples';

/** The answers that name the country a carrier searches numbers in. */
const CARRIER_COUNTRY_KEYS = [
  'numbers.twilio.country',
  'numbers.plivo.country',
  'numbers.signalwire.country',
  'numbers.telnyx.country',
  'numbers.bandwidth.country',
  'numbers.sinch.country',
] as const;

/** The region of a locale like `en-GB`, when it names one. */
export function localeCountry(locale: string | undefined): CountryCode | undefined {
  if (locale === undefined || locale === '') return undefined;
  try {
    const region = new Intl.Locale(locale).maximize().region?.toUpperCase();
    return region !== undefined && isSupportedCountry(region) ? region : undefined;
  } catch {
    return undefined;
  }
}

/** This machine's locale, as the wizard sees it. */
export function machineLocale(): string | undefined {
  return Intl.DateTimeFormat().resolvedOptions().locale;
}

/** The operator's home country: the carrier's search country when given, otherwise the locale's region. */
export function homeCountry(answers: Answers, locale: string | undefined = machineLocale()): CountryCode | undefined {
  for (const key of CARRIER_COUNTRY_KEYS) {
    const value = answers[key];
    const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
    if (isSupportedCountry(code)) return code;
  }
  return localeCountry(locale);
}

/** The country's name in English, or its code when the runtime cannot name it. */
function countryName(country: CountryCode): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(country) ?? country;
  } catch {
    return country;
  }
}

/**
 * How to write a number, in one sentence: with "+" and the country code, shown on an example from the
 * home country, and that a number written as at home is taken too when the country is known.
 */
export function numberFormatHint(country: CountryCode | undefined): string {
  const example =
    country === 'US' ? parsePhoneNumberFromString('+12025550123') : country && getExampleNumber(country, examples);
  if (country === undefined || example === undefined) {
    return 'Start with + and the country code, for example +1 202 555 0123 for a number in the United States.';
  }
  return `Start with + and the country code, for example ${example.formatInternational()} in ${countryName(country)}; a number written as you would at home, like ${example.formatNational()}, works too.`;
}

/** A number in international form, or `undefined` when `value` is not one; a national number is read in `country`. */
export function internationalNumber(value: string, country?: CountryCode): string | undefined {
  // Never silently discard an extension or extract a destination from surrounding prose.
  const parsed = parsePhoneNumberFromString(value.trim(), {
    extract: false,
    ...(country && { defaultCountry: country }),
  });
  return parsed?.isValid() && parsed.ext === undefined ? parsed.number : undefined;
}
