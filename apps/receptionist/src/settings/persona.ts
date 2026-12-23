// How a receptionist answers "what can you do" (PANT-3003): the `persona` block of its settings document.
// Operator text only, below the fixed rules: what it offers (each tied to what it needs, so an offer that is
// not on is never shown), example tasks for an internal receptionist (each tied to a knowledge level, so a
// level it does not read is never shown, D58), whether it says "uhh" now and then (D56), and the department
// and purpose a meeting screener names. The playbook (PANT-3314) says how it runs a conversation; it is never said aloud. The operator's own words live in their install, never in the repo.
import { z } from 'zod';
import { type FrontDesk, OFFER_KINDS, type OfferKind } from '../contracts/screening.js';
import { levelId } from '../knowledge/catalogue.js';

export const PERSONA_CAPS = Object.freeze({
  offers: 8,
  offer: 120,
  examples: 10,
  example: 160,
  department: 60,
  purpose: 300,
  /** The highest referral fee, in percent. */
  referralPercent: 100,
  playbook: 2000,
});

/**
 * The two directions of referral terms (PANT-3315), each with its own range in percent of the referred work:
 * - `we_pay`: what we pay the other party when they bring work to us;
 * - `they_pay`: what the other party pays us when we send work to them.
 * Each is its own field, never one line of shorthand, so the model is never left to guess who pays whom.
 */
export const REFERRAL_DIRECTIONS = ['we_pay', 'they_pay'] as const;
export type ReferralDirection = (typeof REFERRAL_DIRECTIONS)[number];

/**
 * Who a persona speaks for (PANT-3315, D58):
 * - `outside`: talks to people outside the company. It may go deeper on the company, its areas and how it works,
 *   but only from knowledge levels a guest may hear; no internal level reaches it, whatever it is granted.
 * - `inside`: for the team only. It reads the internal levels it is granted, such as meeting figures and finances.
 * Unset keeps the grants as they are. The wall is the knowledge level, checked in code (`knowledge/levels.ts`).
 */
export const PERSONA_AUDIENCES = ['outside', 'inside'] as const;
export type PersonaAudience = (typeof PERSONA_AUDIENCES)[number];

/** A referral fee range in whole percent; `min` equals `max` for a single figure. */
export interface ReferralRange {
  min: number;
  max: number;
}

/** `persona.fillers` when the receptionist sets none: on, for a spoken conversation (operator, 17 Dec). */
export const FILLERS_DEFAULT = true;

const SINGLE_LINE = /^[^\p{Cc}]+$/u;

const text = (key: string, max: number) =>
  z
    .string()
    .min(1, `${key} must be 1 to ${max} characters on one line`)
    .max(max, `${key} must be 1 to ${max} characters on one line`)
    .regex(SINGLE_LINE, `${key} must be 1 to ${max} characters on one line`);

const percent = (key: string) =>
  z
    .number()
    .int(`${key} must be whole percent from 0 to ${PERSONA_CAPS.referralPercent}`)
    .min(0, `${key} must be whole percent from 0 to ${PERSONA_CAPS.referralPercent}`)
    .max(PERSONA_CAPS.referralPercent, `${key} must be whole percent from 0 to ${PERSONA_CAPS.referralPercent}`);

const referralRange = (key: string) =>
  z
    .strictObject({ min: percent(key), max: percent(key) })
    .refine((range) => range.min <= range.max, `${key} must not have a minimum above its maximum`);

export const personaBlock = z.strictObject({
  offers: z
    .array(
      z.strictObject({
        kind: z.enum(OFFER_KINDS, { error: () => `persona.offers kind must be one of ${OFFER_KINDS.join(', ')}` }),
        text: text('persona.offers', PERSONA_CAPS.offer),
      }),
    )
    .max(PERSONA_CAPS.offers, `persona.offers holds at most ${PERSONA_CAPS.offers} offers`)
    .optional(),
  fillers: z.boolean({ error: () => 'persona.fillers must be true or false' }).optional(),
  examples: z
    .array(z.strictObject({ level: levelId, text: text('persona.examples', PERSONA_CAPS.example) }))
    .max(PERSONA_CAPS.examples, `persona.examples holds at most ${PERSONA_CAPS.examples} examples`)
    .optional(),
  department: text('persona.department', PERSONA_CAPS.department).optional(),
  purpose: text('persona.purpose', PERSONA_CAPS.purpose).optional(),
  referral: z
    .strictObject({
      we_pay: referralRange('persona.referral.we_pay').optional(),
      they_pay: referralRange('persona.referral.they_pay').optional(),
    })
    .optional(),
  playbook: text('persona.playbook', PERSONA_CAPS.playbook).optional(),
  audience: z
    .enum(PERSONA_AUDIENCES, { error: () => `persona.audience must be one of ${PERSONA_AUDIENCES.join(', ')}` })
    .optional(),
});

export type PersonaBlock = z.infer<typeof personaBlock>;

/** The `persona` block of a document with every default filled in. */
export interface PersonaSettings {
  offers: readonly { kind: OfferKind; text: string }[];
  fillers: boolean;
  examples: readonly { level: string; text: string }[];
  department?: string;
  purpose?: string;
  referral: Readonly<Partial<Record<ReferralDirection, ReferralRange>>>;
  playbook?: string;
  audience?: PersonaAudience;
}

/** The persona settings of a document; a block that does not parse reads as the defaults. */
export function personaOf(document: object): PersonaSettings {
  const parsed = personaBlock.safeParse((document as { persona?: unknown }).persona ?? {});
  const stored = parsed.success ? parsed.data : {};
  return {
    offers: stored.offers ?? [],
    fillers: stored.fillers ?? FILLERS_DEFAULT,
    examples: stored.examples ?? [],
    ...(stored.department === undefined ? {} : { department: stored.department }),
    ...(stored.purpose === undefined ? {} : { purpose: stored.purpose }),
    referral: stored.referral ?? {},
    ...(stored.playbook === undefined ? {} : { playbook: stored.playbook }),
    ...(stored.audience === undefined ? {} : { audience: stored.audience }),
  };
}

/** The referral terms of the front desk (PANT-3315); nothing when no direction is set. */
export function referralOf(persona: Pick<PersonaSettings, 'referral'>): Pick<FrontDesk, 'referral'> {
  const { we_pay: wePay, they_pay: theyPay } = persona.referral;
  if (wePay === undefined && theyPay === undefined) return {};
  return {
    referral: {
      ...(wePay === undefined ? {} : { wePay: { ...wePay } }),
      ...(theyPay === undefined ? {} : { theyPay: { ...theyPay } }),
    },
  };
}

/**
 * A referral range as the CLI takes it: `10-15`, `10-15%`, `10`, `10%` or `10 to 15`, whole percent from 0 to 100.
 * Undefined when it is none of those or the minimum is above the maximum.
 */
export function parseReferralRange(value: string): ReferralRange | undefined {
  const match = /^(\d{1,3})\s*%?\s*(?:(?:-|–|to)\s*(\d{1,3})\s*%?)?$/i.exec(value.trim());
  if (match === null) return undefined;
  const min = Number(match[1]);
  const max = match[2] === undefined ? min : Number(match[2]);
  return min <= max && max <= PERSONA_CAPS.referralPercent ? { min, max } : undefined;
}

/** How a referral range reads in `settings show`: `10-15%`, or `10%` for a single figure. */
export const referralRangeText = (range: ReferralRange): string =>
  range.min === range.max ? `${range.min}%` : `${range.min}-${range.max}%`;

/**
 * `<head>: <words>` as the CLI takes an offer or an example, for example `transfer: pass on a call`. Undefined when
 * there is no colon, the head is empty or the words are not one line of 1 to `max` characters.
 */
export function splitTagged(value: string, max: number): { head: string; text: string } | undefined {
  const at = value.indexOf(':');
  if (at < 1) return undefined;
  const head = value.slice(0, at).trim().toLowerCase();
  const words = value.slice(at + 1).trim();
  if (head === '' || words.length < 1 || words.length > max || !SINGLE_LINE.test(words)) return undefined;
  return { head, text: words };
}

/** How an offer or an example reads in `settings show` and in `remove`: `<head>: <words>`. */
export const taggedText = (head: string, words: string): string => `${head}: ${words}`;
