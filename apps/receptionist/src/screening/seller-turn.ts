// The seller limits on every channel (D62, PANT-2800): the pitch controller around the turn model, so a
// phone call, a chat, a Gmail thread and a LinkedIn paste are held to the same limits in code.
// The model classifies the sender in the same guarded turn (the operator's signs and fit criteria are
// in the fixed rules); the routing field is stripped before the engine validates the answer. On a
// pitch:
// - no time, forward or link is offered (`select`, `forward` and `send_link` are dropped);
// - no number is said that is not in `sellers.standing_offer` (the decline line when none is set);
// - once `sellers.keep_limit` replies were kept, the closing line is said and the conversation ends,
//   stored as `ended`, why `pitch_kept`.
import { ActionSchema, type EarlyCall, type LlmAdapter, type LlmRequest, startsEarly } from '@cardea/conversation';
import { z } from 'zod';
import type { SellersConfig } from '../contracts/index.js';
import { createPitchController, PITCH_CLOSING_LINE } from './pitch.js';

/** One conversation's seller state; a channel that spans sessions (a LinkedIn thread) seeds `kept`. */
export interface SellerTurnState {
  /** The last turn was a pitch. */
  pitch: boolean;
  /** Replies already kept to this seller. */
  kept: number;
  /** The keep limit was reached and the conversation was ended. */
  closed: boolean;
}

export const newSellerTurnState = (kept = 0): SellerTurnState => ({ pitch: false, kept, closed: false });

const PITCH_FIELD = z
  .boolean()
  .describe('Is the sender pitching or selling to the operator, based on the pitch signs?');

/** Wraps the turn model with the seller limits; answers that are not turn decisions pass through. */
export function sellerTurn(model: LlmAdapter, config: SellersConfig, state: SellerTurnState): LlmAdapter {
  // A guard rephrase asks again in the same turn: a turn's reply is counted once.
  let countedAt = -1;
  // One extended schema per turn schema, so an early call and the turn's own call ask the same thing (PANT-3435).
  const extended = new WeakMap<object, z.ZodType>();
  const withPitch = <T>(request: LlmRequest<T>): LlmRequest<T> | undefined => {
    const schema = request.schema;
    if (!(schema instanceof z.ZodObject) || !schema.shape.say) return undefined;
    let pitched = extended.get(schema);
    if (pitched === undefined) {
      pitched = schema.extend({ pitch: PITCH_FIELD });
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
  return {
    id: model.id,
    ...early,
    async generate<T>(request: LlmRequest<T>) {
      const pitched = withPitch(request);
      if (pitched === undefined) return model.generate(request);
      const response = await model.generate(pitched);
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
          if (
            action.success &&
            (action.data.type === 'select' ||
              action.data.type === 'forward' ||
              action.data.type === 'booking_reschedule' ||
              action.data.type === 'send_link')
          ) {
            answer.action = null;
          }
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
