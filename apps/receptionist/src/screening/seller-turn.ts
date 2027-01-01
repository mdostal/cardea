// The seller limits on every channel (D62, PANT-2800): the pitch controller around the turn model, so a
// phone call, a chat, a Gmail thread and a LinkedIn paste are held to the same limits in code.
// The model classifies the sender in the same guarded turn (the operator's signs and fit criteria are
// in the fixed rules); the routing field is stripped before the engine validates the answer. On a
// pitch:
// - no time, forward or link is offered (`select`, `forward` and `send_link` are dropped);
// - no number is said that is not in `sellers.standing_offer` nor one the sender said (a fixed line instead);
// - once `sellers.keep_limit` replies were kept, the closing line is said and the conversation ends,
//   stored as `ended`, why `pitch_kept`.
// With `sellers.handling: hear_out` (PANT-3540) the model says what the caller brings instead: work is
// screened as usual, a seller or a would-be partner is heard out (at least `HEAR_OUT_KEEP_MIN` replies, no
// figure but the standing offer, their own and a partner's one direction, no time, forward or link) and asked for
// one page unless `house_rules.ask_one_pager` is off. When it is unclear they are asked once: by the model, by the
// which-question, or, with the partner rule on, by its direction question, never by both. The kind first heard
// sticks, so a seller cannot talk their way to a forward.
// A fixed line is the last resort (PANT-3537): it stands in only for a reply that breaks one of these.
// `active` says whether the limits hold right now: a meeting it takes part in as a guest screens nobody, so its
// turns pass through untouched until it hosts again.
import {
  ActionSchema,
  beforeParting,
  type EarlyCall,
  type LlmAdapter,
  type LlmRequest,
  saysGoodbye,
  startsEarly,
} from '@cardea/conversation';
import { z } from 'zod';
import { type FrontDesk, HEAR_OUT_KEEP_MIN, type HeardKind, type SellersConfig } from '../contracts/index.js';
import {
  asksDirection,
  directionTerms,
  PARTNER_DIRECTION_QUESTION,
  type PartnerDirection,
  type PartnerTurnState,
} from './partner-turn.js';
import {
  createPitchController,
  declineLine,
  extraNumbersInPitchReply,
  HEAR_OUT_CLOSING_LINE,
  HEAR_OUT_NOTED_LINE,
  HEAR_OUT_ON_FILE_LINE,
  HEAR_OUT_WHICH_QUESTION,
  PITCH_CLOSING_LINE,
  PITCH_KEEP_OPEN_LINE,
  PITCH_LAST_ASK_LINE,
  PITCH_PASSED_ON_LINE,
  withoutTheirFigures,
} from './pitch.js';
import { saidIn } from './said.js';

export type { HeardKind };

/** One conversation's seller state; a channel that spans sessions (a LinkedIn thread) seeds `kept`. */
export interface SellerTurnState {
  /** The last turn was a pitch. */
  pitch: boolean;
  /** Replies already kept to this seller. */
  kept: number;
  /** The keep limit was reached and the conversation was ended. */
  closed: boolean;
  /** Hearing out: the kind first heard; it does not change afterwards. */
  kind?: HeardKind;
  /** Hearing out: the history length of the turn the which-question was asked in. */
  askedWhichAt?: number;
  /** At the limit they were asked, once, how to reach them (PANT-3537). */
  lastAsk?: boolean;
}

export const newSellerTurnState = (kept = 0): SellerTurnState => ({ pitch: false, kept, closed: false });

const PITCH_FIELD = z
  .boolean()
  .describe('Is the sender pitching or selling to the operator, based on the pitch signs?');

const BRINGS_FIELD = z
  .enum(['work', 'sell', 'partner', 'unclear'])
  .describe(
    'What the caller brings: "sell" when they want the operator to buy, pay for or join something; "partner" when they propose sending each other referrals or working together; "unclear" only when they offer something and you cannot tell which; "work" for anyone else.',
  );

const DROPPED_ON_PITCH = new Set(['select', 'forward', 'booking_reschedule', 'send_link']);

const EMAIL = /[^\s@<>]+@[^\s@<>]+\.[^\s@<>,;]*[^\s@<>,;.]/;

/** They say goodbye on this turn: nothing is asked of them any more (PANT-4295). */
const isLeaving = (request: LlmRequest<unknown>): boolean =>
  saysGoodbye(
    (request.input.context ?? [])
      .map((part) => (part.origin === 'party' && part.type === 'text' ? part.text : ''))
      .join(' '),
  );

/** They gave a number or an email address, or were asked for one; or they are leaving, and nobody asks. */
const waysToReach = (request: LlmRequest<unknown>): boolean => {
  const said = saidIn(request);
  return (
    isLeaving(request) ||
    EMAIL.test(said) ||
    /(?:\d[\s().-]*){7,}/.test(said) ||
    request.history.some(
      (line) => line.role === 'assistant' && /\b(?:reach you|(?:number|e-?mail)[^.]*\?)/i.test(line.text),
    )
  );
};

export interface SellerTurnOptions {
  /** Whether the limits hold right now; always, by default. */
  active?: (() => boolean) | undefined;
  /** Somebody is on a call or a chat and may have to be asked how to reach them; a mail thread knows. */
  live?: boolean;
  /** The partner rule of this conversation, when it is on (screening/partner-turn.ts, which wraps this). */
  partner?: { state: PartnerTurnState; referral: NonNullable<FrontDesk['referral']> };
  /** Matched public knowledge entries for the current turn, whose grounded figures may be stated. */
  sayable?: () => readonly string[];
}

/** Wraps the turn model with the seller limits; answers that are not turn decisions pass through. */
export function sellerTurn(
  model: LlmAdapter,
  config: SellersConfig,
  state: SellerTurnState,
  { active = () => true, live = false, partner, sayable }: SellerTurnOptions = {},
): LlmAdapter {
  // A guard rephrase asks again in the same turn: a turn's reply is counted once.
  let countedAt = -1;
  // One extended schema per turn schema, so an early call and the turn's own call ask the same thing (PANT-3435).
  const extended = new WeakMap<object, z.ZodType>();
  const hearOut = config.handling === 'hear_out';
  const withPitch = <T>(request: LlmRequest<T>): LlmRequest<T> | undefined => {
    const schema = request.schema;
    if (!(schema instanceof z.ZodObject) || !schema.shape.say || !active()) return undefined;
    let pitched = extended.get(schema);
    if (pitched === undefined) {
      pitched = hearOut ? schema.extend({ brings: BRINGS_FIELD }) : schema.extend({ pitch: PITCH_FIELD });
      extended.set(schema, pitched);
    }
    return { ...request, schema: pitched as unknown as LlmRequest<T>['schema'] };
  };
  // The early call only asks: the seller state moves when the turn's own call takes the answer.
  const early = startsEarly(model)
    ? {
        early<T>(request: LlmRequest<T>, call: EarlyCall) {
          model.early(withPitch(request) ?? request, call);
        },
      }
    : {};
  /** What a heard-out person may be told in figures: the standing offer, matched public knowledge, and a partner's own direction. */
  const termsFor = (answer: Record<string, unknown>): string => {
    const parts: string[] = [];
    if (config.standingOffer) parts.push(config.standingOffer);
    const entries = sayable?.() ?? [];
    if (entries.length > 0) parts.push(...entries);
    if (partner === undefined || state.kind !== 'partner') return parts.join(' ');
    const named = answer.partner_direction;
    const direction =
      partner.state.direction ?? (named === 'brings_work' || named === 'wants_work' ? named : undefined);
    // Not known yet: the partner rule around this one asks, or leaves the terms to the team.
    const known: readonly PartnerDirection[] = direction === undefined ? ['brings_work', 'wants_work'] : [direction];
    return [...parts, ...known.map((way) => directionTerms(partner.referral, way))].join(' ');
  };
  /** Asks once what an unclear caller brings: the model's own question stands, a fixed one is the last resort. */
  const askWhich = (answer: Record<string, unknown>, say: string, said: string, turn: number): void => {
    if (state.askedWhichAt !== undefined && state.askedWhichAt !== turn) return;
    const asked = partner?.state;
    if (asked !== undefined) {
      const known = answer.partner_direction === 'brings_work' || answer.partner_direction === 'wants_work';
      if (known || asked.direction !== undefined || (asked.askedAt !== undefined && asked.askedAt !== turn)) return;
    }
    state.askedWhichAt = turn;
    const allowed = [config.standingOffer ?? '', ...(sayable?.() ?? [])].join(' ');
    const breaks = extraNumbersInPitchReply(withoutTheirFigures(say, said), allowed).length > 0;
    if (!say.includes('?') || breaks)
      answer.say = asked === undefined ? HEAR_OUT_WHICH_QUESTION : PARTNER_DIRECTION_QUESTION;
    if (asked !== undefined && asksDirection(answer.say as string)) asked.askedAt = turn;
    answer.action = null;
  };
  const hearOutTurn = (answer: Record<string, unknown>, brings: unknown, request: LlmRequest<unknown>): void => {
    const turn = request.history.length;
    const heard: HeardKind | undefined = brings === 'sell' ? 'seller' : brings === 'partner' ? 'partner' : undefined;
    state.kind ??= heard;
    state.pitch = state.kind !== undefined;
    if (typeof answer.say !== 'string') return;
    const said = saidIn(request);
    if (!state.pitch) {
      if (brings === 'unclear' && !isLeaving(request)) askWhich(answer, answer.say, said, turn);
      return;
    }
    const full = state.kept >= Math.max(config.keepLimit, HEAR_OUT_KEEP_MIN);
    if (full && !state.closed && !state.lastAsk && live && !waysToReach(request)) {
      state.lastAsk = true;
      answer.say = PITCH_LAST_ASK_LINE;
      answer.action = null;
      return;
    }
    if (state.closed || state.lastAsk || full) {
      state.closed = true;
      // An email is promised only when one will be held: the ask is on and there is an address to write to.
      const page = config.askOnePager !== false && (!live || EMAIL.test(said));
      answer.say = page ? HEAR_OUT_CLOSING_LINE : HEAR_OUT_ON_FILE_LINE;
      answer.action = { type: 'end', reason: 'completed' };
      return;
    }
    if (extraNumbersInPitchReply(withoutTheirFigures(answer.say, said), termsFor(answer)).length > 0)
      answer.say = HEAR_OUT_NOTED_LINE;
    const action = ActionSchema.safeParse(answer.action);
    const type = action.success ? action.data.type : undefined;
    if (type !== undefined && DROPPED_ON_PITCH.has(type)) answer.action = null;
    // Nobody hangs up before it is known, refused or asked how to reach them (PANT-3537).
    if (live && (type === 'end' || type === 'take_message') && !waysToReach(request)) {
      const say = answer.say as string;
      if (!say.includes('?'))
        answer.say = `${beforeParting(say)} ${state.kept === 0 ? PITCH_KEEP_OPEN_LINE : PITCH_LAST_ASK_LINE}`.trim();
      answer.action = null;
    }
    if (countedAt !== turn) {
      countedAt = turn;
      state.kept += 1;
    }
  };
  return {
    id: model.id,
    ...(model.streams === undefined ? {} : { streams: model.streams }),
    ...early,
    async generate<T>(request: LlmRequest<T>) {
      const pitched = withPitch(request);
      if (pitched === undefined) return model.generate(request);
      const response = await model.generate(pitched);
      if (hearOut) {
        const { brings, ...answer } = response.value as Record<string, unknown>;
        hearOutTurn(answer, brings, request);
        return { ...response, value: answer as T };
      }
      const { pitch, ...answer } = response.value as Record<string, unknown>;
      state.pitch = pitch === true;
      if (state.lastAsk && typeof answer.say === 'string') {
        // They answered the last ask, or did not: the message goes to the operator either way.
        const action = ActionSchema.safeParse(answer.action);
        answer.say = PITCH_PASSED_ON_LINE;
        const taken = action.success && action.data?.type === 'take_message' ? action.data.message : {};
        // The address they just gave goes in the note, where the ask for the page is read from (PANT-3530).
        const email = EMAIL.exec(saidIn(request))?.[0];
        const note = taken.note ?? (email === undefined ? undefined : `Email: ${email}`);
        answer.action = { type: 'take_message', message: { ...taken, ...(note === undefined ? {} : { note }) } };
      } else if (state.pitch && typeof answer.say === 'string') {
        if (!state.closed && state.kept >= config.keepLimit && live && !waysToReach(request)) {
          state.lastAsk = true;
          answer.say = PITCH_LAST_ASK_LINE;
          answer.action = null;
        } else if (state.closed || state.kept >= config.keepLimit) {
          state.closed = true;
          answer.say = PITCH_CLOSING_LINE;
          answer.action = { type: 'end', reason: 'no_fit' };
        } else {
          const first = state.kept === 0;
          answer.say = createPitchController(config, state.kept).evaluateReply(answer.say, {
            said: saidIn(request),
          }).say;
          const action = ActionSchema.safeParse(answer.action);
          if (action.success && DROPPED_ON_PITCH.has(action.data.type)) answer.action = null;
          // They were just asked what to pass on: the conversation is not closed over their answer.
          if (
            first &&
            !isLeaving(request) &&
            config.standingOffer === undefined &&
            action.success &&
            action.data.type === 'take_message'
          ) {
            answer.action = null;
          }
          // Turning them down, or having their message, is no reason to hang up before anybody knows how to reach
          // them. The model's answer stays; only a first reply that is nothing but a goodbye gets the fixed line.
          const closes = action.success && (action.data.type === 'end' || action.data.type === 'take_message');
          if (live && closes && !waysToReach(request) && !(answer.say as string).includes('?')) {
            const answered = beforeParting(answer.say as string);
            const ask = action.data.type === 'end' || first ? PITCH_KEEP_OPEN_LINE : PITCH_LAST_ASK_LINE;
            answer.say = answered === '' && first ? declineLine(config) : `${answered} ${ask}`.trim();
            answer.action = null;
          }
          if (countedAt !== request.history.length) {
            countedAt = request.history.length;
            state.kept += 1;
          }
        }
      }
      return { ...response, value: answer as T };
    },
  };
}
