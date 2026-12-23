// How a receptionist answers "what can you do" (PANT-3003): the `persona` block of its settings document.
// Operator text only, below the fixed rules: what it offers (each tied to what it needs, so an offer that is
// not on is never shown), example tasks for an internal receptionist (each tied to a knowledge level, so a
// level it does not read is never shown, D58), whether it says "uhh" now and then (D56), and the department
// and purpose a meeting screener names. The playbook (PANT-3314) says how it runs a conversation; it is never said aloud. The operator's own words live in their install, never in the repo.
import { z } from 'zod';
import { OFFER_KINDS, type OfferKind } from '../contracts/screening.js';
import { levelId } from '../knowledge/catalogue.js';

export const PERSONA_CAPS = Object.freeze({
  offers: 8,
  offer: 120,
  examples: 10,
  example: 160,
  department: 60,
  purpose: 300,
  playbook: 2000,
});

/** `persona.fillers` when the receptionist sets none: on, for a spoken conversation (operator, 17 Dec). */
export const FILLERS_DEFAULT = true;

const SINGLE_LINE = /^[^\p{Cc}]+$/u;

const text = (key: string, max: number) =>
  z
    .string()
    .min(1, `${key} must be 1 to ${max} characters on one line`)
    .max(max, `${key} must be 1 to ${max} characters on one line`)
    .regex(SINGLE_LINE, `${key} must be 1 to ${max} characters on one line`);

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
  playbook: text('persona.playbook', PERSONA_CAPS.playbook).optional(),
});

export type PersonaBlock = z.infer<typeof personaBlock>;

/** The `persona` block of a document with every default filled in. */
export interface PersonaSettings {
  offers: readonly { kind: OfferKind; text: string }[];
  fillers: boolean;
  examples: readonly { level: string; text: string }[];
  department?: string;
  purpose?: string;
  playbook?: string;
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
    ...(stored.playbook === undefined ? {} : { playbook: stored.playbook }),
  };
}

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
