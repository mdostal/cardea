import type { NumberCheck } from '../../contracts/index.js';

/**
 * What the phone network said of a caller's number (STIR/SHAKEN), read only from a callback whose
 * signature was checked (PANT-3622). `verified` is the one value that lets a number be
 * `carrier_attested`; `not_verified` means it could be spoofed; `unchecked` means the carrier gave no
 * answer, or one Cardea does not know. Not verified alone never refuses a caller.
 */

interface Warns {
  warn(fields: Record<string, unknown>, msg: string): void;
}

const PLIVO: Record<string, NumberCheck> = {
  Verified: 'verified',
  'Not Verified': 'not_verified',
  'Not Applicable': 'unchecked',
};
// Twilio's documented values (twilio.com/docs/voice/trusted-calling-with-shakenstir). A diverted or
// passed-through call is checked against another provider's certificate, so it is not the caller's
// own number that passed: not verified, like partial attestation (B, C) and every failure.
const TWILIO_VERIFIED = 'TN-Validation-Passed-A';
const TWILIO_KNOWN = /^(TN-Validation-(Passed|Failed)(-[ABC](-Diverted|-Passthrough)?)?|No-TN-Validation|NULL)$/;

let unknown = 0;
/** How many callbacks carried a value Cardea does not know, since the process started; the values are never kept. */
export const unknownNumberChecks = () => unknown;
function strange(carrier: string, log: Warns | undefined): NumberCheck {
  unknown += 1;
  log?.warn({ carrier, unknown }, 'the carrier sent a number check Cardea does not know; the number stays unverified');
  return 'unchecked';
}

/** Plivo's `STIRVerification` (`stir_verification` in its record of a call): `Verified`, `Not Verified` or `Not Applicable`. */
export function plivoNumberCheck(value: string | null | undefined, log?: Warns): NumberCheck {
  if (value === undefined || value === null || value === '') return 'unchecked';
  return Object.hasOwn(PLIVO, value) ? (PLIVO[value] as NumberCheck) : strange('plivo', log);
}

/** Twilio's `StirVerstat`: only `TN-Validation-Passed-A` is verified. */
export function twilioNumberCheck(value: string | undefined, log?: Warns): NumberCheck {
  if (value === undefined || value === '') return 'unchecked';
  if (value === TWILIO_VERIFIED) return 'verified';
  return TWILIO_KNOWN.test(value) ? 'not_verified' : strange('twilio', log);
}
