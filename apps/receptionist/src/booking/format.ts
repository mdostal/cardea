// Fixed-text formatting and output verification for booking conversations (d4-booking-contract).
//
// What callers hear is fixed text: the time requested or booked, in the caller's time zone when
// known, otherwise in the operator's, and the zone is always named.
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

/** A zone as people say it ("Central Time"), never its database name ("America/Chicago"). */
export function spokenZone(timeZone: string): string {
  if (/^(?:Etc\/)?(?:UTC|GMT)$/i.test(timeZone)) return 'UTC';
  // A fixed recent date: the name is the zone's own ("Central Time"), not that of the season.
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longGeneric' })
    .formatToParts(new Date(Date.UTC(2026, 0, 1)))
    .find((part) => part.type === 'timeZoneName')?.value;
  return name ?? timeZone;
}

/** Fixed text when a slot has been booked (`booking.mode: book`). */
export function formatBookedLine(isoUtc: string, timeZone: string): string {
  return `You are booked for ${formatSlotTime(isoUtc, timeZone)}, ${spokenZone(timeZone)}.`;
}

/** Fixed text when a slot has been requested for operator approval (`booking.mode: hold`). */
export function formatHeldLine(isoUtc: string, timeZone: string): string {
  return `I have requested ${formatSlotTime(isoUtc, timeZone)}, ${spokenZone(timeZone)}. That is a request, not a booking: it waits for a yes, and the invitation goes out once it is approved.`;
}

/** Fixed text when the chosen slot was taken meanwhile, offering up to two other times. */
export function formatSlotTakenLine(alternatives: readonly { start: string }[], timeZone: string): string {
  if (alternatives.length === 0) {
    return 'That time was just taken, and there are no other open times right now. I can take a message instead.';
  }
  const labels = alternatives.slice(0, 2).map((s) => formatSlotTime(s.start, timeZone));
  return `That time was just taken. Here are other open times, in ${spokenZone(timeZone)}: ${labels.join(' or ')}. Which would you like?`;
}

/** Fixed text offering 2 or 3 free times from the list. */
export function formatOfferLine(slots: readonly { start: string }[], timeZone: string): string {
  const labels = slots.slice(0, 3).map((s) => formatSlotTime(s.start, timeZone));
  return `Here are the available times, in ${spokenZone(timeZone)}: ${labels.join(', ')}. Which one works for you?`;
}

/** Fixed text reading back an email address letter by letter before using it for a booking. */
export function formatEmailReadback(email: string, again = false): string {
  const spelled = email
    .split('')
    .map((ch) => (ch === '@' ? 'at' : ch === '.' ? 'dot' : ch))
    .join(' ');
  return again
    ? `Please say yes or no. I have ${spelled}. Is that your email address?`
    : `Just to confirm your email address: ${spelled}. Is that right?`;
}

/** Extracts numeric clock times (e.g. "10:00 AM", "3:30 pm", "14:00", "2pm", "5 pm") from text. */
const TIME_TOKEN_RE = /\b(?:[01]?\d|2[0-3]):[0-5]\d(?:\s?[ap]\.?m\.?)?|\b(?:1[0-2]|0?[1-9])\s?[ap]\.?m\.?\b/gi;

/** Extracts spelled-out clock times (e.g. "three o'clock", "half past two", "noon", "midnight"). */
const SPELLED_TIME_RE =
  /\b(?:(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+o'?\s*clock|(?:half|quarter)\s+(?:past|to)\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)|noon|midnight)\b/i;

/** Extracts weekday names. */
const WEEKDAY_RE = /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi;

function normalizeTimeToken(raw: string): string {
  return raw.toLowerCase().replace(/\./g, '').replace(/\s+/g, '');
}

function labelMatchesTime(label: string, normTime: string): boolean {
  const tokens = label.match(TIME_TOKEN_RE) ?? [];
  for (const tok of tokens) {
    const norm = normalizeTimeToken(tok);
    if (norm === normTime) return true;
    if (norm.includes(':00') && norm.replace(':00', '') === normTime) return true;
    if (normTime.includes(':00') && normTime.replace(':00', '') === norm) return true;
  }
  return false;
}

/**
 * Returns true if `text` mentions a clock time, spelled-out hour, or day+time combination that does
 * not match any of `offeredLabels`. Used to guarantee the model never states an unoffered time (D4.15).
 */
export function mentionsUnofferedTime(text: string, offeredLabels: readonly string[]): boolean {
  if (offeredLabels.length === 0) return false;
  if (SPELLED_TIME_RE.test(text)) return true;

  const foundTimes = (text.match(TIME_TOKEN_RE) ?? []).map(normalizeTimeToken);
  const foundDays = (text.match(WEEKDAY_RE) ?? []).map((d) => d.toLowerCase());
  if (foundTimes.length === 0 && foundDays.length === 0) return false;

  const lowerLabels = offeredLabels.map((l) => l.toLowerCase());

  // Every mentioned weekday must appear in at least one offered label.
  for (const day of foundDays) {
    if (!lowerLabels.some((l) => l.includes(day))) return true;
  }

  // Every mentioned clock time must appear in at least one offered label.
  for (const time of foundTimes) {
    if (!offeredLabels.some((l) => labelMatchesTime(l, time))) return true;
  }

  // If both a weekday and a clock time are mentioned, at least one offered label must match both together.
  if (foundDays.length > 0 && foundTimes.length > 0) {
    for (const day of foundDays) {
      const matchingDayLabels = offeredLabels.filter((l) => l.toLowerCase().includes(day));
      const anyTimeMatchesDay = foundTimes.some((t) => matchingDayLabels.some((l) => labelMatchesTime(l, t)));
      if (!anyTimeMatchesDay) return true;
    }
  }

  return false;
}
