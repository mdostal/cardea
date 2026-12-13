// The number policy for dialling into a meeting (j3-invite-parser, plan sections
// 4.3 and 4.8). A dial-in number comes from an invitation a stranger wrote, so
// it is called only when it is an ordinary number in a country the operator
// allowed. Number types come from libphonenumber-js with its full metadata
// (`/max`): the default metadata cannot tell number types apart.
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

/** Why a number may not be called. */
export const NUMBER_REFUSALS = ['not_a_number', 'premium_rate', 'shared_cost', 'unknown_type', 'country_not_allowed'] as const;
export type NumberRefusal = (typeof NUMBER_REFUSALS)[number];

export type NumberDecision = { allowed: true; country: string } | { allowed: false; reason: NumberRefusal };

// E.164: a plus, a non-zero first digit and at most 15 digits in all.
const E164 = /^\+[1-9]\d{6,14}$/;

/**
 * Whether `e164` may be called. Checked in this order: it is a valid E.164
 * number; its type is known and is neither premium rate nor shared cost; its
 * country is one of `allowedCountries` (ISO 3166 alpha-2, upper case).
 */
export function allowed(e164: string, allowedCountries: readonly string[]): NumberDecision {
  if (typeof e164 !== 'string' || !E164.test(e164)) return { allowed: false, reason: 'not_a_number' };
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed || !parsed.isValid() || parsed.number !== e164) return { allowed: false, reason: 'not_a_number' };
  const type = parsed.getType();
  if (type === undefined) return { allowed: false, reason: 'unknown_type' };
  if (type === 'PREMIUM_RATE') return { allowed: false, reason: 'premium_rate' };
  if (type === 'SHARED_COST') return { allowed: false, reason: 'shared_cost' };
  const country = parsed.country;
  if (country === undefined || !allowedCountries.includes(country)) {
    return { allowed: false, reason: 'country_not_allowed' };
  }
  return { allowed: true, country };
}

/** The E.164 form of a number written with a leading plus and separators, or undefined. */
export function toE164(written: string): string | undefined {
  if (written.length > 40) return undefined;
  const digits = written.replace(/[^\d]/g, '');
  if (digits.length < 7 || digits.length > 15 || digits.startsWith('0')) return undefined;
  const parsed = parsePhoneNumberFromString(`+${digits}`);
  if (!parsed || !parsed.isValid()) return undefined;
  return parsed.number;
}
