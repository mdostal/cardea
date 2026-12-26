// The operator's own rules for calls (PANT-3530, "Your rules"): who always gets through and who never does,
// what is urgent and at what hours, whether a seller is asked for a one-page summary, whether a partner is asked
// which way the work goes, whether prices come only from the knowledge, and how things reach the operator.
// Sensible rules are on from the start: nothing is stored until the operator changes one, and `houseRulesOf`
// fills in every default. Pure: it reads and writes nothing.
import { z } from 'zod';

export const HOUSE_RULES_LIST_MAX = 50;
export const URGENT_SIGNS_MAX = 20;
export const URGENT_SIGN_MAX_CHARS = 120;

/** How things reach the operator: each at once, gathered in the daily list, or at once only above a score. */
export const DELIVERY_MODES = ['now', 'daily', 'above_score'] as const;
export type DeliveryMode = (typeof DELIVERY_MODES)[number];

export const DELIVERY_SCORE = { min: 0, max: 100, default: 70 } as const;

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
export const URGENT_HOURS_DEFAULT = '08:00-20:00';

const flag = (name: string) => z.boolean({ error: () => `house_rules.${name} must be true or false` });
const callerList = (name: string) =>
  z
    .array(
      z.string().refine((value) => callerKey(value) === value, {
        error: () => `house_rules.${name} entries must be a phone number like +15550100 or an email address`,
      }),
    )
    .max(HOUSE_RULES_LIST_MAX, `house_rules.${name} holds at most ${HOUSE_RULES_LIST_MAX} entries`);

export const houseRulesBlock = z.strictObject({
  prices_from_knowledge: flag('prices_from_knowledge').optional(),
  ask_one_pager: flag('ask_one_pager').optional(),
  one_pager_auto_send: flag('one_pager_auto_send').optional(),
  partner_direction: flag('partner_direction').optional(),
  always_through: callerList('always_through').optional(),
  never_through: callerList('never_through').optional(),
  urgent_signs: z
    .array(
      z
        .string()
        .min(1)
        .max(URGENT_SIGN_MAX_CHARS)
        .regex(/^[^\p{Cc}]+$/u, `house_rules.urgent_signs entries must be 1 to ${URGENT_SIGN_MAX_CHARS} characters`),
    )
    .max(URGENT_SIGNS_MAX, `house_rules.urgent_signs holds at most ${URGENT_SIGNS_MAX} entries`)
    .optional(),
  urgent_hours: z.string().regex(URGENT_HOURS, 'house_rules.urgent_hours must look like 08:00-20:00').optional(),
  delivery: z
    .enum(DELIVERY_MODES, { error: () => `house_rules.delivery must be ${DELIVERY_MODES.join(', ')}` })
    .optional(),
  delivery_score: z
    .number()
    .int()
    .min(DELIVERY_SCORE.min)
    .max(DELIVERY_SCORE.max, `house_rules.delivery_score must be a whole number from 0 to 100`)
    .optional(),
});

export type StoredHouseRules = z.infer<typeof houseRulesBlock>;

/** What callers who sound urgent usually say, until the operator writes their own. */
export const URGENT_SIGNS_DEFAULT: readonly string[] = Object.freeze([
  'It is urgent or an emergency',
  'Something is down or broken right now',
  'A deadline is today',
]);

/** The rules with every default filled in. */
export interface HouseRulesSettings {
  prices_from_knowledge: boolean;
  ask_one_pager: boolean;
  one_pager_auto_send: boolean;
  partner_direction: boolean;
  always_through: readonly string[];
  never_through: readonly string[];
  urgent_signs: readonly string[];
  urgent_hours: string;
  delivery: DeliveryMode;
  delivery_score: number;
}

/** The rules of a document, each stored value or its default. */
export function houseRulesOf(document: { house_rules?: StoredHouseRules }): HouseRulesSettings {
  const stored = document.house_rules ?? {};
  return {
    prices_from_knowledge: stored.prices_from_knowledge ?? true,
    ask_one_pager: stored.ask_one_pager ?? true,
    one_pager_auto_send: stored.one_pager_auto_send ?? false,
    partner_direction: stored.partner_direction ?? true,
    always_through: stored.always_through ?? [],
    never_through: stored.never_through ?? [],
    urgent_signs: stored.urgent_signs ?? URGENT_SIGNS_DEFAULT,
    urgent_hours: stored.urgent_hours ?? URGENT_HOURS_DEFAULT,
    delivery: stored.delivery ?? 'now',
    delivery_score: stored.delivery_score ?? DELIVERY_SCORE.default,
  };
}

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
