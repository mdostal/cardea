// The list of phones callers are put through to, as an operator changes it (PANT-3738, D152). Pure: what is asked is
// laid over what is stored, and every new number is checked. A number is never repeated in a refusal.
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { z } from 'zod';
import { type ForwardTarget, SCREENING_CAPS } from '../screening/config.js';

/** One phone as asked for: one that is stored (`id` alone keeps it), the operator's own phone, or a number. */
export interface AskedTarget {
  id?: string | undefined;
  label?: string | undefined;
  number?: string | undefined;
  own?: true | undefined;
}

export const DEFAULT_OWN_LABEL = 'the owner';

const ENTRY = 'write each phone as label=number or label=mine, or the id of one that is stored';

/** `the owner=mine; the studio=+1…; target-1`, for a terminal; `none` is an empty list. */
export function targetsFromText(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (value.trim() === 'none') return [];
  return value
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map((part) => {
      const at = part.lastIndexOf('=');
      if (at === -1) return { id: part };
      const label = part.slice(0, at).trim();
      const phone = part.slice(at + 1).trim();
      return phone === 'mine' ? { label, own: true } : { label, number: phone };
    });
}

export const askedTargets = z
  .array(
    z
      .strictObject({
        id: z
          .string()
          .regex(/^[a-z0-9-]{1,32}$/, ENTRY)
          .optional(),
        label: z.string().trim().min(1).max(SCREENING_CAPS.label).optional(),
        number: z.string().trim().min(1).max(40).optional(),
        own: z.literal(true).optional(),
      })
      .refine(({ id, number, own }) => (number === undefined ? 0 : 1) + (own ? 1 : 0) === (id === undefined ? 1 : 0), {
        message: ENTRY,
      })
      .refine(({ id, label, own }) => id !== undefined || own === true || label !== undefined, {
        message: 'say what the assistant calls this phone',
      }),
  )
  .max(SCREENING_CAPS.targets, `at most ${SCREENING_CAPS.targets} phones`);

export type TargetPlan = { ok: true; targets: ForwardTarget[] } | { ok: false; reason: string };

const refuse = (reason: string): TargetPlan => ({ ok: false, reason });

/** What a new number is checked against. */
export interface NumberFacts {
  /** Numbers that reach this install: every receptionist's own, and lines that forward to one. */
  answering: ReadonlySet<string>;
  /** The country of the receptionist's own number, when it has one. */
  country: string | undefined;
  /** The operator ticked that a number may be in another country. */
  abroad: boolean;
}

/** The E.164 form of a new number, or why it is not taken. */
export function checkedNumber(typed: string, facts: NumberFacts): { e164: string } | { reason: string } {
  const parsed = parsePhoneNumberFromString(typed);
  if (!parsed?.isValid())
    return {
      reason: 'That is not a full phone number. Write it with + and the country code; a short number does not work.',
    };
  const type = parsed.getType();
  if (type === 'PREMIUM_RATE' || type === 'SHARED_COST')
    return { reason: 'That is a number that costs extra to call, so callers are not put through to it.' };
  if (facts.answering.has(parsed.number))
    return { reason: 'Cardea itself answers that number, so a caller would go round in a circle.' };
  if (!facts.abroad && facts.country !== undefined && parsed.country !== facts.country)
    return { reason: 'That number is in another country, and calls there can cost more. Tick that this is meant.' };
  return { e164: parsed.number };
}

/** The country a number belongs to, as an ISO code; undefined when it names none. */
export const countryOf = (e164: string): string | undefined => parsePhoneNumberFromString(e164)?.country;

/** Lays what is asked over what is stored. New numbers are not checked here; `checkedNumber` does that first. */
export function plannedTargets(asked: readonly AskedTarget[], stored: readonly ForwardTarget[]): TargetPlan {
  const targets: ForwardTarget[] = [];
  const ids = new Set([...stored.map(({ id }) => id), ...asked.flatMap(({ id }) => id ?? [])]);
  const free = (wanted: string): string => {
    let id = wanted;
    for (let n = 2; ids.has(id); n++) id = `${wanted}-${n}`;
    ids.add(id);
    return id;
  };
  for (const { id, label, number, own } of asked) {
    if (id !== undefined) {
      const kept = stored.find((target) => target.id === id);
      if (kept === undefined) return refuse('One of these phones is no longer on the list. Look at the list again.');
      targets.push(label === undefined ? kept : { ...kept, label });
    } else if (own) targets.push({ id: free('my-phone'), label: label ?? DEFAULT_OWN_LABEL, own: true });
    else if (number !== undefined) targets.push({ id: free('phone'), label: label ?? '', e164: number });
  }
  const phones = targets.map((target) => (target.own ? 'own' : target.e164));
  if (new Set(phones).size < phones.length) return refuse('The same phone is on the list twice.');
  if (new Set(targets.map(({ id }) => id)).size < targets.length) return refuse('The same phone is on the list twice.');
  return { ok: true, targets };
}
