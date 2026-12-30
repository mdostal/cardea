// The operator's own rules for calls (PANT-3530), as the call path reads them: their shape, a caller the operator
// names as it is compared, and whether a moment falls inside urgent hours. Pure, and outside settings/ so the call
// path (screening/through.ts) reaches it without the settings model (test/boundary/no-operations-from-model.test.ts).
// settings/house-rules.ts holds the stored block and its defaults, and re-exports these.

/** How things reach the operator: each at once, gathered in the daily list, or at once only above a score. */
export const DELIVERY_MODES = ['now', 'daily', 'above_score'] as const;
export type DeliveryMode = (typeof DELIVERY_MODES)[number];

/** The operator's rules, each stored value or its default (`houseRulesOf` in settings/house-rules.ts). */
export interface HouseRulesSettings {
  prices_from_knowledge: boolean;
  ask_one_pager: boolean;
  one_pager_auto_send: boolean;
  partner_direction: boolean;
  always_through: readonly string[];
  never_through: readonly string[];
  urgent_signs: readonly string[];
  urgent_hours: string;
  /** Real questions somebody answers before a put-through or a booking, per kind of enquiry (PANT-4292). */
  questions_first_project: number;
  questions_first_job: number;
  questions_first_partner: number;
  questions_first_other: number;
  delivery: DeliveryMode;
  delivery_score: number;
}

/** A caller the operator names: a phone number in international form, or an email address. */
const E164 = /^\+[1-9]\d{6,14}$/;
const EMAIL = /^[^\s@\p{Cc}]{1,64}@[^\s@\p{Cc}]{1,190}\.[^\s@\p{Cc}]{2,63}$/u;

/** A phone number or email address as it is compared: digits only after the +, or the address in lower case. */
export function callerKey(value: string): string | undefined {
  const trimmed = value.trim();
  const phone = trimmed.replace(/[\s().-]/g, '');
  if (E164.test(phone)) return phone;
  if (EMAIL.test(trimmed)) return trimmed.toLowerCase();
  return undefined;
}

/** `HH:MM-HH:MM` in the booking time zone; the end may be before the start, for hours that run past midnight. */
export const URGENT_HOURS = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;

/** Whether `atMs` falls inside `hours` (`HH:MM-HH:MM`) in `timeZone`. */
export function withinHours(hours: string, atMs: number, timeZone: string): boolean {
  const match = URGENT_HOURS.exec(hours);
  if (match === null) return false;
  const [from, to] = hours.split('-').map((part) => {
    const [h, m] = part.split(':').map(Number);
    return (h as number) * 60 + (m as number);
  }) as [number, number];
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(atMs))
    .reduce<Record<string, string>>((acc, part) => ({ ...acc, [part.type]: part.value }), {});
  const now = Number(parts.hour) * 60 + Number(parts.minute);
  return from <= to ? now >= from && now < to : now >= from || now < to;
}
