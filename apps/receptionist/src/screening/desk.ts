// "What can you do?" answered like a person at a front desk (PANT-3003, D38 layers one and two). The fixed rules
// say how the answer is shaped; code decides what may be offered and tells the model, by question id only, what
// the one bridge question back to the screening asks for:
//
// - an offer is shown only when what it needs is on in this conversation, whatever the operator wrote, and the
//   defaults are built the same way, so the receptionist never offers what it cannot do;
// - the notice on the turn the caller asks names the screening questions still without an answer, so the bridge
//   never asks for what the caller already gave; on the next turn there is no such notice.
//
// The operator's own words (`persona.offers`) live in their install. Nothing the caller said reaches the notice.
import type { DeskOffer, FrontDesk, OfferKind, ScreeningConfig } from '../contracts/index.js';

/** What the receptionist can do in one conversation, decided by code as the conversation starts. */
export type DeskAbilities = Readonly<Record<OfferKind, boolean>>;

/**
 * The shipped wording of each offer, used when the operator wrote none that is on. Generic on purpose: the
 * company's name comes from the receptionist's own settings and knowledge, never from code.
 */
export const DEFAULT_OFFERS: Readonly<Record<OfferKind, string>> = Object.freeze({
  knowledge: 'answer questions about who we are and what we do',
  message: 'take your details and pass on a message',
  transfer: 'put you through to the right person',
  booking: 'find a time to meet',
  partner_fit: 'see whether there is a fit to work together',
});

/** The most offers shown to the model; the rules ask it to name two to five of them. */
export const OFFERS_SHOWN_MAX = 5;

/** The most screening questions one bridge question asks for: "your name and the company you are calling from". */
export const BRIDGE_MAX = 2;

/** What the receptionist can do in a conversation, from what is on as it starts. */
export function deskAbilities(input: {
  config: Pick<ScreeningConfig, 'forwardTargets' | 'fitCriteria'>;
  answering: boolean;
  booking: boolean;
}): DeskAbilities {
  return Object.freeze({
    knowledge: input.answering,
    // Taking a message is always possible: it is the way every conversation can end.
    message: true,
    transfer: input.config.forwardTargets.length > 0,
    booking: input.booking,
    partner_fit: input.config.fitCriteria.length > 0,
  });
}

/**
 * The offers for one conversation: the operator's that are on, in their order; when none of theirs is on, the
 * shipped wording of each that is. Never more than `OFFERS_SHOWN_MAX`.
 */
export function offersFor(written: readonly DeskOffer[], can: DeskAbilities): readonly DeskOffer[] {
  const own = written.filter((offer) => can[offer.kind]);
  const chosen =
    own.length > 0
      ? own
      : (Object.keys(DEFAULT_OFFERS) as OfferKind[])
          .filter((kind) => can[kind])
          .map((kind) => ({ kind, text: DEFAULT_OFFERS[kind] }));
  return Object.freeze(chosen.slice(0, OFFERS_SHOWN_MAX).map((offer) => Object.freeze({ ...offer })));
}

/** The desk of a conversation: the loaded settings, offers narrowed to what is on. Absent settings: defaults. */
export function deskFor(loaded: FrontDesk | undefined, can: DeskAbilities): FrontDesk {
  return Object.freeze({
    offers: offersFor(loaded?.offers ?? [], can),
    examples: Object.freeze([...(loaded?.examples ?? [])]),
    fillers: loaded?.fillers ?? false,
    ...(loaded?.department === undefined ? {} : { department: loaded.department }),
    ...(loaded?.purpose === undefined ? {} : { purpose: loaded.purpose }),
    ...(loaded?.styleNotes?.length ? { styleNotes: Object.freeze([...loaded.styleNotes]) } : {}),
    ...(loaded?.knowledgeDrafts?.length ? { knowledgeDrafts: Object.freeze([...loaded.knowledgeDrafts]) } : {}),
    ...(loaded?.referral === undefined ? {} : { referral: Object.freeze({ ...loaded.referral }) }),
    ...(loaded?.audience === undefined ? {} : { audience: loaded.audience }),
    ...(loaded?.playbook === undefined ? {} : { playbook: loaded.playbook }),
    ...(loaded?.research === undefined
      ? {}
      : {
          research: Object.freeze({
            findings: Object.freeze(loaded.research.findings.map((one) => Object.freeze({ ...one }))),
            drive: loaded.research.drive,
          }),
        }),
  });
}

// Ways people ask what the receptionist is for. A sentence that asks something else ("what do you do for a
// living", said of the caller's own work) is not one: these all ask about "you" as the one answering.
const ASKS_WHAT_YOU_DO = [
  /\bwhat (?:else )?(?:can|could|do|would) you (?:do|help (?:me )?with|offer)\b(?! for a living)/i,
  /\bwhat (?:are|r) you (?:able to do|for|here for|doing here)\b/i,
  /\bhow (?:can|could|do|would) you help\b/i,
  /\bwhat (?:kind|sort) of (?:things|stuff) (?:can|do) you\b/i,
  /\bwhat(?:'s| is) (?:your (?:job|role|purpose)|this (?:line|number) for)\b/i,
  /\bwhat do you handle\b/i,
  /\bwhy are you (?:here|in this (?:meeting|call))\b/i,
];

/** Whether the caller is asking what the receptionist can do. */
export function asksWhatYouDo(said: string): boolean {
  return ASKS_WHAT_YOU_DO.some((pattern) => pattern.test(said));
}

/**
 * The notice for the turn the caller asks what the receptionist can do. `left` are the ids of the screening
 * questions still without an answer, in order; the bridge asks for the first `BRIDGE_MAX` of them. With none
 * left, it asks what they would like to do next.
 */
export function deskNotice(left: readonly string[]): string {
  const bridge =
    left.length === 0
      ? 'no screening question is left to ask in this reply, so ask only what they would like to do next'
      : `ask in one question for what they have not told you yet of: ${left.slice(0, BRIDGE_MAX).join(', ')}`;
  return `The caller is asking what you can do. Answer as the rules say, from "What you can offer" in the operator settings, then ${bridge}. Do not list what you can offer again in a later reply unless they ask again.`;
}
