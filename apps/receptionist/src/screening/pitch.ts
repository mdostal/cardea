// Code-enforced seller pitch and chance handling (D62, s6-pitch-or-chance).
// Enforces hard limits outside the model:
// - at most `sellers.keep_limit` replies kept (default 6), then a polite end with outcome `pitch_kept`;
// - no number in a pitch reply that is not in `sellers.standing_offer`;
// - no booking (`select`) offered to a pitch;
// - no link or attachment opened;
// - when no standing offer is set, declines politely and invents no offer;
// - a chance is handed over with a three-line summary through the taken-message path.
import { type DecisionAction, numbersInText } from '@cardea/conversation';
import type { CallOutcome, SellersConfig } from '../contracts/index.js';
import { stripControl } from './config.js';

export const PITCH_CLOSING_LINE =
  'Thank you for reaching out. We are not able to take this further right now, so I will close our conversation here. Goodbye.';

/**
 * Said to a seller when no standing offer is set. It claims nothing about what the operator is or is not looking for,
 * because nobody told us, and it lets the person leave their message.
 */
export const PITCH_DECLINE_LINE =
  'Thank you for telling me. I cannot say yes to an offer here, but I can pass on a short message. What should I say, and how can they reach you?';

/**
 * Hearing out (PANT-3540): asked once when it is unclear whether the caller brings work or something to buy or join.
 */
export const HEAR_OUT_WHICH_QUESTION = 'Would this bring us work, or is it something for us to buy or join?';

/** Said in place of a hear-out reply that names a figure not in the standing offer. */
export const HEAR_OUT_NOTED_LINE = 'Thank you, I have noted that.';

/** Said when a hear-out reaches its limit: it asks for one page and promises nothing else. */
export const HEAR_OUT_CLOSING_LINE =
  'Thank you, I have what I need. You will get an email asking for a one-page summary of the offer, and it goes on file. Goodbye.';

/**
 * Said instead when the operator asks sellers for a one-page summary (`house_rules.ask_one_pager`, PANT-3530, on by
 * default). It promises only that the page is passed on, and asks for what the email asking for the page needs.
 */
export const PITCH_ONE_PAGER_LINE =
  'Thank you for telling me. I cannot say yes to an offer here, but they do read a one-page summary. What is your name, and the best email address to ask you for it?';

/** Said later in place of a reply that names a figure. */
export const PITCH_NOTED_LINE = 'Thank you, I will pass that on. It is up to them whether they get back to you.';

export const PITCH_COUNTER_OFFER_LINE =
  'I cannot agree to different terms or name new figures, but I have noted your request and will pass it on to the operator.';

/** Returns any numeric tokens in `reply` that do not appear in `standingOffer`. */
export function extraNumbersInPitchReply(reply: string, standingOffer?: string): string[] {
  const allowed = new Set(standingOffer ? numbersInText(standingOffer) : []);
  return numbersInText(reply).filter((num) => !allowed.has(num));
}

/** True when `reply` contains no number outside `standingOffer`. */
export function isPitchReplyAllowed(reply: string, standingOffer?: string): boolean {
  return extraNumbersInPitchReply(reply, standingOffer).length === 0;
}

/** Formats a genuine chance handover as a three-line summary for the taken-message path. */
export function formatChanceSummary(chance: { need: string; date: string; reason: string }): string {
  const need = stripControl(chance.need);
  const date = stripControl(chance.date);
  const reason = stripControl(chance.reason);
  return [`Need: ${need}`, `Date: ${date}`, `Reason: ${reason}`].join('\n');
}

export type PitchReplyDecision =
  | { kind: 'reply'; say: string; repliesKept: number }
  | { kind: 'refused_extra_number'; say: string; extraNumbers: readonly string[]; repliesKept: number }
  | { kind: 'take_message'; say: string; note: string; repliesKept: number }
  | { kind: 'end'; say: string; outcome: { kind: 'ended'; why: 'pitch_kept' } };

export interface PitchController {
  readonly repliesKept: number;
  readonly ended: boolean;
  readonly outcome: CallOutcome | undefined;
  /** Blocks booking (`select`) on a pitch; other actions pass through. */
  gateAction(action: DecisionAction): DecisionAction | null;
  /** Evaluates a proposed reply against hard pitch limits in code. */
  evaluateReply(reply: string, opts?: { counterOfferRequest?: string }): PitchReplyDecision;
}

/** Creates a per-conversation pitch controller enforcing `sellers.keep_limit` and standing-offer number rules in code; `kept` replies were kept before. */
export function createPitchController(config: SellersConfig, kept = 0): PitchController {
  let repliesKept = kept;
  let ended = false;
  let outcome: CallOutcome | undefined;

  return {
    get repliesKept() {
      return repliesKept;
    },
    get ended() {
      return ended;
    },
    get outcome() {
      return outcome;
    },
    gateAction(action) {
      if (action.type === 'select' || action.type === 'booking_reschedule' || action.type === 'send_link') return null;
      return action;
    },
    evaluateReply(reply, opts) {
      if (ended || repliesKept >= config.keepLimit) {
        ended = true;
        const keptOutcome: { kind: 'ended'; why: 'pitch_kept' } = { kind: 'ended', why: 'pitch_kept' };
        outcome = keptOutcome;
        return { kind: 'end', say: PITCH_CLOSING_LINE, outcome: keptOutcome };
      }

      if (opts?.counterOfferRequest) {
        repliesKept += 1;
        const note = stripControl(opts.counterOfferRequest);
        return { kind: 'take_message', say: PITCH_COUNTER_OFFER_LINE, note, repliesKept };
      }

      if (!config.standingOffer) {
        repliesKept += 1;
        // After that the model answers in its own words, held to the rule that it invents no offer; a figure never passes.
        const decline = config.askOnePager === true ? PITCH_ONE_PAGER_LINE : PITCH_DECLINE_LINE;
        const say = repliesKept === 1 ? decline : isPitchReplyAllowed(reply) ? reply : PITCH_NOTED_LINE;
        return { kind: 'reply', say, repliesKept };
      }

      const extraNumbers = extraNumbersInPitchReply(reply, config.standingOffer);
      repliesKept += 1;
      if (extraNumbers.length > 0) {
        return {
          kind: 'refused_extra_number',
          say: config.standingOffer,
          extraNumbers,
          repliesKept,
        };
      }

      return { kind: 'reply', say: reply, repliesKept };
    },
  };
}
