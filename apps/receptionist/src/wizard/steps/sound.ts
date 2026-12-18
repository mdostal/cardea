// The wizard's "How should it sound?" step (PANT-3007, D56). One plain question with the answer pre-picked and one
// optional line, both defaulted, so setup can skip it entirely:
//
// - `persona.sound`: casual and human (the default: small fillers like "uh" now and then, on calls), polished (no
//   fillers) or brief (no fillers, small talk kept to a few words). It becomes `persona.fillers` and `chattiness`;
// - `persona.offers`: anything it should always offer when asked what it can do, separated by ";". Left empty, the
//   offers are built from what is turned on (PANT-3003). `<kind>: <words>` ties one to what it needs, like
//   `transfer: put you through to sales`; words alone are always offered (kind `message`).
//
// Each answer is a setting the operator can change later with `cardea settings set` (D56). They are operator text
// below the fixed rules (D38, D67): nothing here changes a fixed rule. Both are protected keys (D41), so an answer
// other than the default counts only from the terminal; over the API and MCP it waits for a person's approval.
import type { Answers } from '@cardea/conversation';
import { type Chattiness, OFFER_KINDS, type OfferKind } from '../../contracts/screening.js';
import { FILLERS_DEFAULT, PERSONA_CAPS, splitTagged } from '../../settings/persona.js';
import type { CoreWizardStep } from '../plan.js';
import { BRAND_KEY } from './core.js';

export const SOUND_STEP_ID = 'sound';
export const SOUND_KEY = 'persona.sound';
export const ALWAYS_OFFER_KEY = 'persona.offers';

export const SOUNDS = ['casual', 'polished', 'brief'] as const;
export type Sound = (typeof SOUNDS)[number];
export const DEFAULT_SOUND: Sound = 'casual';

/** What one sound stores: whether it says "uhh" now and then, and how much small talk it makes. */
export const SOUND_SETTINGS: Readonly<Record<Sound, { fillers: boolean; chattiness: Chattiness }>> = Object.freeze({
  casual: { fillers: FILLERS_DEFAULT, chattiness: 'normal' },
  polished: { fillers: false, chattiness: 'normal' },
  brief: { fillers: false, chattiness: 'brief' },
});

/** The line suggested to try first, so the operator hears how it answers "what can you do" (PANT-3003). */
export const SUGGESTED_FIRST_LINE = 'what can you do?';

/** One offer as the settings keep it. */
export interface SoundOffer {
  kind: OfferKind;
  text: string;
}

/** What the step's answers store: only what differs from a receptionist with no persona settings. */
export interface SoundChoice {
  sound: Sound;
  /** Set when the sound turns fillers off. */
  fillers?: false;
  /** Set when the sound keeps small talk brief. */
  chattiness?: Chattiness;
  /** The offers typed, in order; empty when none was. */
  offers: SoundOffer[];
}

const text = (value: Answers[string]): string => (typeof value === 'string' ? value.trim() : '');

/** The offers of one typed line, or why it is not usable. */
export function parseOffers(line: string): { ok: true; offers: SoundOffer[] } | { ok: false; reason: string } {
  const items = line
    .split(';')
    .map((item) => item.trim())
    .filter((item) => item !== '');
  if (items.length > PERSONA_CAPS.offers) {
    return { ok: false, reason: `${ALWAYS_OFFER_KEY} holds at most ${PERSONA_CAPS.offers} offers.` };
  }
  const offers: SoundOffer[] = [];
  for (const item of items) {
    const tagged = splitTagged(item, PERSONA_CAPS.offer);
    const kind = OFFER_KINDS.find((candidate) => candidate === tagged?.head);
    const offer =
      kind !== undefined && tagged !== undefined
        ? { kind, text: tagged.text }
        : { kind: 'message' as const, text: item };
    if (offer.text.length > PERSONA_CAPS.offer) {
      return { ok: false, reason: `${ALWAYS_OFFER_KEY}: each offer is at most ${PERSONA_CAPS.offer} characters.` };
    }
    offers.push(offer);
  }
  return { ok: true, offers };
}

/** What the step's answers come to, or why they are not usable. Left out, each answer is its default. */
export function soundOf(answers: Answers): { ok: true; choice: SoundChoice } | { ok: false; reason: string } {
  const given = text(answers[SOUND_KEY]);
  const sound = given === '' ? DEFAULT_SOUND : SOUNDS.find((candidate) => candidate === given);
  if (sound === undefined) return { ok: false, reason: `${SOUND_KEY} must be one of: ${SOUNDS.join(', ')}.` };
  const parsed = parseOffers(text(answers[ALWAYS_OFFER_KEY]));
  if (!parsed.ok) return parsed;
  const stored = SOUND_SETTINGS[sound];
  return {
    ok: true,
    choice: {
      sound,
      ...(stored.fillers === FILLERS_DEFAULT ? {} : { fillers: false as const }),
      ...(stored.chattiness === 'normal' ? {} : { chattiness: stored.chattiness }),
      offers: parsed.offers,
    },
  };
}

/** True when the answers store nothing: the default sound and no offers. Any other answer is a protected change (D41). */
export function soundIsDefault(answers: Answers): boolean {
  const result = soundOf(answers);
  return result.ok && result.choice.sound === DEFAULT_SOUND && result.choice.offers.length === 0;
}

/** The step, titled with the name callers hear. */
export function soundStep(answers: Answers): CoreWizardStep {
  const name = text(answers[BRAND_KEY]) || 'it';
  return {
    id: SOUND_STEP_ID,
    title: `How should ${name} sound?`,
    help: [
      'Press Enter for casual and human: it says a small "uh" or "so" now and then on calls.',
      'Anything it should always offer when asked what it can do? Separate several with ";".',
      'Left empty, it offers what is turned on. You can change both later in settings, and try it',
      'out once it is set up.',
    ].join('\n'),
    fields: [
      {
        name: SOUND_KEY,
        label: 'How it sounds',
        kind: 'choice',
        required: false,
        default: DEFAULT_SOUND,
        choices: [...SOUNDS],
      },
      {
        name: ALWAYS_OFFER_KEY,
        label: 'Anything it should always offer? (Enter: what is turned on)',
        kind: 'text',
        required: false,
      },
    ],
    check: (given) => {
      const result = soundOf(given);
      return result.ok ? undefined : result.reason;
    },
  };
}
