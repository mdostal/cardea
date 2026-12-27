// Code-enforced seller pitch and chance handling (D62, s6-pitch-or-chance).
// Enforces hard limits outside the model:
// - at most `sellers.keep_limit` replies kept (default 6), then a polite end with outcome `pitch_kept`;
// - no number in a pitch reply that is not in `sellers.standing_offer`;
// - no booking (`select`) offered to a pitch;
// - no link or attachment opened;
// - when no standing offer is set, declines politely and invents no offer;
// - a chance is handed over with a three-line summary through the taken-message path.
import {
  commitsToFigure,
  type DecisionAction,
  numbersInText,
  sentencesIn,
  spelledToDigits,
} from '@cardea/conversation';
import type { CallOutcome, SellersConfig } from '../contracts/index.js';
import { stripControl } from './config.js';

export const PITCH_CLOSING_LINE =
  'Thank you for reaching out. We are not able to take this further right now, so I will close our conversation here. Goodbye.';

/**
 * Said in place of a first reply to a seller that names a figure of its own. It claims nothing about what the operator is or is not looking for,
 * because nobody told us, and it lets the person leave their message.
 */
export const PITCH_DECLINE_LINE =
  'Thank you for telling me. I cannot say yes to an offer here, but I can pass on a short message. What should I say, and how can they reach you?';

/**
 * Hearing out (PANT-3540): asked once when it is unclear whether the caller brings work or something to buy or join
 * and the model's own reply asks nothing.
 */
export const HEAR_OUT_WHICH_QUESTION = 'Would this bring us work, or is it something for us to buy or join?';

/** Said in place of a hear-out reply that names a figure not in the standing offer. */
export const HEAR_OUT_NOTED_LINE = 'Thank you, I have noted that.';

/** Said when a hear-out reaches its limit: it asks for one page and promises nothing else. */
export const HEAR_OUT_CLOSING_LINE =
  'Thank you, I have what I need. You will get an email asking for a one-page summary of the offer, and it goes on file. Goodbye.';

/** Said instead when no page is asked for (`house_rules.ask_one_pager` off) or there is no address to write to. */
export const HEAR_OUT_ON_FILE_LINE = 'Thank you, I have what I need, and it goes on file. Goodbye.';

/**
 * Said instead when the operator asks sellers for a one-page summary (`house_rules.ask_one_pager`, PANT-3530, on by
 * default). It promises only that the page is passed on, and asks for what the email asking for the page needs.
 */
export const PITCH_ONE_PAGER_LINE =
  'Thank you for telling me. I cannot say yes to an offer here, but they do read a one-page summary. What is your name, and the best email address to ask you for it?';

/** The fixed first line for a seller: the last resort for a reply that breaks a rule. */
export const declineLine = (config: Pick<SellersConfig, 'askOnePager'>): string =>
  config.askOnePager === true ? PITCH_ONE_PAGER_LINE : PITCH_DECLINE_LINE;

/** Said later in place of a reply that names a figure. */
export const PITCH_NOTED_LINE = 'Thank you, I will pass that on. It is up to them whether they get back to you.';

/** Said once at the keep limit in place of the closing line, when nobody knows how to reach them (PANT-3537). */
export const PITCH_LAST_ASK_LINE =
  'I have what I need to pass this on. What is the best number or email to reach you, in case they want to come back to it?';

/** Closes after that ask, whatever they said. */
export const PITCH_PASSED_ON_LINE =
  'Thank you, I will pass that on. Somebody here decides, and will get back to you if it is of interest. Goodbye.';

/** Said after the model's own answer to an offer when it was about to hang up without knowing how to reach them. */
export const PITCH_KEEP_OPEN_LINE =
  'I can still note it for the team. What should they know about it, and what is the best number or email to reach you?';

export const PITCH_COUNTER_OFFER_LINE =
  'I cannot agree to different terms or name new figures, but I have noted your request and will pass it on to the operator.';

/** The figures in a text; "ten percent", "10 percent" and "10%" are one figure, and both ends of a range are percentages. */
const figuresIn = (text: string): string[] =>
  numbersInText(
    spelledToDigits(text.normalize('NFKC'))
      .replace(/(\d)\s?(?:percent|per cent)\b/gi, '$1%')
      .replace(/\b(\d+(?:\.\d+)?)(?=\s?(?:to|and|or|-|–)\s?\d+(?:\.\d+)?%)/gi, '$1%'),
  );

/**
 * The reply without the sentences that only name a figure the caller named themselves ("About your ten percent…").
 * A sentence that would give or take that figure stays in, so the figure counts as one of ours.
 */
export function withoutTheirFigures(reply: string, said: string): string {
  const theirs = new Set(figuresIn(said));
  return sentencesIn(reply)
    .filter((sentence) => commitsToFigure(sentence) || figuresIn(sentence).some((n) => !theirs.has(n)))
    .join(' ');
}

/** Returns any numeric tokens in `reply` that do not appear in `standingOffer`. */
export function extraNumbersInPitchReply(reply: string, standingOffer?: string): string[] {
  const allowed = new Set(standingOffer ? figuresIn(standingOffer) : []);
  return figuresIn(reply).filter((num) => !allowed.has(num));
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
  /** `said` is what the caller said so far: a reply may name their own figures back to them. */
  evaluateReply(reply: string, opts?: { counterOfferRequest?: string; said?: string }): PitchReplyDecision;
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
        // The model answers in its own words (PANT-3537); a fixed line is said only in place of a reply that names a
        // figure the caller did not. An acceptance is the guard's to stop (PANT-3530).
        const line = repliesKept === 1 ? declineLine(config) : PITCH_NOTED_LINE;
        return {
          kind: 'reply',
          say: isPitchReplyAllowed(withoutTheirFigures(reply, opts?.said ?? '')) ? reply : line,
          repliesKept,
        };
      }

      const extraNumbers = extraNumbersInPitchReply(withoutTheirFigures(reply, opts?.said ?? ''), config.standingOffer);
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
