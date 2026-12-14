// Fixed-text formatting and output verification for booking conversations (d4-booking-contract).
//
// What callers hear is fixed text: the time requested or booked, in the caller's time zone when
// known, otherwise in the operator's and said so.
// The model never states a time that is not in the offered list.

/** Formats a UTC ISO instant in the given IANA time zone as a clear spoken/written label. */
export function formatSlotTime(isoUtc: string, timeZone: string): string {
  const date = new Date(isoUtc);
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

function zoneSuffix(timeZone: string, callerZoneKnown: boolean): string {
  return callerZoneKnown ? ` (${timeZone})` : ` (${timeZone}, operator's time zone)`;
}

/** Fixed text when a slot has been booked (`booking.mode: book`). */
export function formatBookedLine(isoUtc: string, timeZone: string, callerZoneKnown: boolean): string {
  return `You are booked for ${formatSlotTime(isoUtc, timeZone)}${zoneSuffix(timeZone, callerZoneKnown)}.`;
}

/** Fixed text when a slot has been requested for operator approval (`booking.mode: hold`). */
export function formatHeldLine(isoUtc: string, timeZone: string, callerZoneKnown: boolean): string {
  return `I have requested ${formatSlotTime(isoUtc, timeZone)}${zoneSuffix(timeZone, callerZoneKnown)}. The operator will confirm it shortly.`;
}

/** Fixed text when the chosen slot was taken meanwhile, offering up to two other times. */
export function formatSlotTakenLine(
  alternatives: readonly { start: string }[],
  timeZone: string,
  callerZoneKnown: boolean,
): string {
  const suffix = zoneSuffix(timeZone, callerZoneKnown);
  if (alternatives.length === 0) {
    return 'That time was just taken, and there are no other open times right now. I can take a message instead.';
  }
  const labels = alternatives.slice(0, 2).map((s) => formatSlotTime(s.start, timeZone));
  return `That time was just taken. Here are other open times${suffix}: ${labels.join(' or ')}. Which would you like?`;
}

/** Fixed text offering 2 or 3 free times from the list. */
export function formatOfferLine(
  slots: readonly { start: string }[],
  timeZone: string,
  callerZoneKnown: boolean,
): string {
  const suffix = zoneSuffix(timeZone, callerZoneKnown);
  const labels = slots.slice(0, 3).map((s) => formatSlotTime(s.start, timeZone));
  return `Here are the available times${suffix}: ${labels.join(', ')}. Which one works for you?`;
}

/** Fixed text reading back an email address letter by letter before using it for a booking. */
export function formatEmailReadback(email: string): string {
  const spelled = email
    .split('')
    .map((ch) => (ch === '@' ? 'at' : ch === '.' ? 'dot' : ch))
    .join(' ');
  return `Just to confirm your email address: ${spelled}. Is that right?`;
}

/** Extracts time-like tokens (e.g. "10:00 AM", "3:30 pm", "14:00", "2pm", "5 pm") from text. */
const TIME_TOKEN_RE = /\b(?:[01]?\d|2[0-3]):[0-5]\d(?:\s?[ap]\.?m\.?)?|\b(?:1[0-2]|0?[1-9])\s?[ap]\.?m\.?\b/gi;

function normalizeTimeToken(raw: string): string {
  return raw.toLowerCase().replace(/\./g, '').replace(/\s+/g, '');
}

/**
 * Returns true if `text` mentions a clock time that does not appear in any of `offeredLabels`.
 * Used to guarantee the model never states a time that was not in the offered list (D4.15).
 */
export function mentionsUnofferedTime(text: string, offeredLabels: readonly string[]): boolean {
  const found = text.match(TIME_TOKEN_RE);
  if (!found || found.length === 0) return false;
  const allowed = new Set<string>();
  for (const label of offeredLabels) {
    const labelTokens = label.match(TIME_TOKEN_RE) ?? [];
    for (const tok of labelTokens) {
      const norm = normalizeTimeToken(tok);
      allowed.add(norm);
      // Also allow "10am" when label has "10:00am"
      if (norm.includes(':00')) allowed.add(norm.replace(':00', ''));
    }
  }
  for (const tok of found) {
    const norm = normalizeTimeToken(tok);
    if (!allowed.has(norm)) return true;
  }
  return false;
}
