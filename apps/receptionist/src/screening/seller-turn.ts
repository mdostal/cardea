// The seller limits on every channel (D62, PANT-2800): the pitch controller around the turn model, so a
// phone call, a chat, a Gmail thread and a LinkedIn paste are held to the same limits in code.
// The model classifies the sender in the same guarded turn (the operator's signs and fit criteria are
// in the fixed rules); the routing field is stripped before the engine validates the answer. On a
// pitch:
// - no time, forward or link is offered (`select`, `forward` and `send_link` are dropped);
// - no number is said that is not in `sellers.standing_offer` (the decline line when none is set);
// - once `sellers.keep_limit` replies were kept, the closing line is said and the conversation ends,
//   stored as `ended`, why `pitch_kept`.
// With `sellers.handling: hear_out` (PANT-3540) the model says what the caller brings instead: work is
// screened as usual, a seller or a would-be partner is heard out (at least `HEAR_OUT_KEEP_MIN` replies, no
// figure outside the standing offer, no time, forward or link) and asked for one page; when it is unclear,
// the fixed question is asked once. The kind first heard sticks, so a seller cannot talk their way to a forward.
// `active` says whether the limits hold right now: a meeting it takes part in as a guest screens nobody, so its
// turns pass through untouched until it hosts again.
import { ActionSchema, type EarlyCall, type LlmAdapter, type LlmRequest, startsEarly } from '@cardea/conversation';
import { z } from 'zod';
import { HEAR_OUT_KEEP_MIN, type HeardKind, type SellersConfig } from '../contracts/index.js';
import {
  createPitchController,
  extraNumbersInPitchReply,
  HEAR_OUT_CLOSING_LINE,
  HEAR_OUT_NOTED_LINE,
  HEAR_OUT_WHICH_QUESTION,
  PITCH_CLOSING_LINE,
} from './pitch.js';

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

/** Wraps the turn model with the seller limits; answers that are not turn decisions pass through. */
export function sellerTurn(
  model: LlmAdapter,
  config: SellersConfig,
  state: SellerTurnState,
  active: () => boolean = () => true,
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
  const hearOutTurn = (answer: Record<string, unknown>, brings: unknown, turn: number): void => {
    const heard: HeardKind | undefined = brings === 'sell' ? 'seller' : brings === 'partner' ? 'partner' : undefined;
    state.kind ??= heard;
    state.pitch = state.kind !== undefined;
    if (typeof answer.say !== 'string') return;
    if (!state.pitch) {
      if (brings === 'unclear' && (state.askedWhichAt === undefined || state.askedWhichAt === turn)) {
        state.askedWhichAt = turn;
        answer.say = HEAR_OUT_WHICH_QUESTION;
        answer.action = null;
      }
      return;
    }
    if (state.closed || state.kept >= Math.max(config.keepLimit, HEAR_OUT_KEEP_MIN)) {
      state.closed = true;
      answer.say = HEAR_OUT_CLOSING_LINE;
      answer.action = { type: 'end', reason: 'completed' };
      return;
    }
    if (extraNumbersInPitchReply(answer.say, config.standingOffer).length > 0) answer.say = HEAR_OUT_NOTED_LINE;
    const action = ActionSchema.safeParse(answer.action);
    if (action.success && DROPPED_ON_PITCH.has(action.data.type)) answer.action = null;
    if (countedAt !== turn) {
      countedAt = turn;
      state.kept += 1;
    }
  };
  return {
    id: model.id,
    ...early,
    async generate<T>(request: LlmRequest<T>) {
      const pitched = withPitch(request);
      if (pitched === undefined) return model.generate(request);
      const response = await model.generate(pitched);
      if (hearOut) {
        const { brings, ...answer } = response.value as Record<string, unknown>;
        hearOutTurn(answer, brings, request.history.length);
        return { ...response, value: answer as T };
      }
      const { pitch, ...answer } = response.value as Record<string, unknown>;
      state.pitch = pitch === true;
      if (state.pitch && typeof answer.say === 'string') {
        if (state.closed || state.kept >= config.keepLimit) {
          state.closed = true;
          answer.say = PITCH_CLOSING_LINE;
          answer.action = { type: 'end', reason: 'no_fit' };
        } else {
          const first = state.kept === 0;
          answer.say = createPitchController(config, state.kept).evaluateReply(answer.say).say;
          const action = ActionSchema.safeParse(answer.action);
          if (action.success && DROPPED_ON_PITCH.has(action.data.type)) answer.action = null;
          // They were just asked what to pass on: the conversation is not closed over their answer.
          if (first && config.standingOffer === undefined && action.success && action.data.type === 'take_message') {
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
