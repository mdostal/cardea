/** What the phone network said of a caller's number, as the carrier reported it (PANT-3622). */
export type NumberCheck = 'verified' | 'not_verified' | 'unchecked';

export const NUMBER_CHECK_WORDS: Record<NumberCheck, string> = {
  verified: 'Number verified by the phone network',
  not_verified: 'Number not verified: it could be spoofed',
  unchecked: 'Could not be checked',
};

export const isNumberCheck = (value: unknown): value is NumberCheck =>
  value === 'verified' || value === 'not_verified' || value === 'unchecked';

/** The badge class for a check: only a verified number reads as fine; a possibly spoofed one warns. */
export const numberCheckBadge = (check: NumberCheck) =>
  check === 'verified' ? 'badge ok' : check === 'not_verified' ? 'badge warn' : 'badge info';
