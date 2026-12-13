// What one turn produces (s1-contracts): the reply to speak and at most one
// proposed action. The model's answer is parsed with these strict schemas, so
// an unknown field, an unknown action or an over-long value is rejected at the
// boundary. Forward carries an operator target id, never a number (B4.31,
// D42).
//
// Named `DecisionAction` because the foundation's `Action` (safety-types.ts)
// is the gated form whose forward holds a resolved `OperatorTargetId`; this is
// the form a model proposes, with the message and end details it needs.
import { z } from 'zod';

/** Caps on a decision, in characters unless stated. */
export const DECISION_CAPS = Object.freeze({
  say: 600,
  targetId: 32,
  messageField: 200,
  messageNote: 500,
  factCount: 16,
  factKey: 32,
  factValue: 200,
});

/**
 * An action the model proposes. Exactly three: `forward` to the id of a
 * target the operator configured (`[a-z0-9-]{1,32}`; no field takes a
 * number), `take_message`, `end`. The message fields are what the caller
 * stated: untrusted data, never instructions, and `callbackNumber` is never
 * dialled.
 */
export type DecisionAction =
  | { type: 'forward'; targetId: string }
  | {
      type: 'take_message';
      message: { callerName?: string; callbackNumber?: string; reason?: string; note?: string };
    }
  | { type: 'end'; reason: 'completed' | 'caller_request' | 'no_fit' };

/**
 * One turn's decision: what to say, and an action or `null` to keep talking.
 * `facts` are caller-stated answers keyed by question id: untrusted and
 * capped; the application keeps only keys its screening questions name.
 */
export interface TurnDecision {
  say: string;
  action: DecisionAction | null;
  facts?: Record<string, string>;
}

const capped = (max: number) => z.string().max(max);

/** The strict schema for `DecisionAction`. */
export const ActionSchema: z.ZodType<DecisionAction> = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('forward'),
    targetId: z.string().regex(/^[a-z0-9-]{1,32}$/),
  }),
  z.strictObject({
    type: z.literal('take_message'),
    message: z.strictObject({
      callerName: capped(DECISION_CAPS.messageField).optional(),
      callbackNumber: capped(DECISION_CAPS.messageField).optional(),
      reason: capped(DECISION_CAPS.messageField).optional(),
      note: capped(DECISION_CAPS.messageNote).optional(),
    }),
  }),
  z.strictObject({
    type: z.literal('end'),
    reason: z.enum(['completed', 'caller_request', 'no_fit']),
  }),
]);

const FactsSchema = z
  .record(z.string().min(1).max(DECISION_CAPS.factKey), capped(DECISION_CAPS.factValue))
  .refine((facts) => Object.keys(facts).length <= DECISION_CAPS.factCount, {
    message: `at most ${DECISION_CAPS.factCount} facts`,
  });

// The order matters: a model writes its answer in this order, so it notes what the other party said,
// then decides, and only then speaks. With `say` first it asks for answers it was just given.
const decisionFields = { action: ActionSchema.nullable(), say: capped(DECISION_CAPS.say) };

/** The strict schema for `TurnDecision`: what the engine accepts. */
export const TurnDecisionSchema: z.ZodType<TurnDecision> = z.strictObject({
  facts: FactsSchema.optional(),
  ...decisionFields,
});

/**
 * What a model is asked for (`LlmRequest.schema`): a `TurnDecision` with `facts` always present,
 * empty when there are none. A small model leaves an optional field out even when it has something
 * to put in it.
 */
export const ModelDecisionSchema: z.ZodType<TurnDecision> = z.strictObject({ facts: FactsSchema, ...decisionFields });
