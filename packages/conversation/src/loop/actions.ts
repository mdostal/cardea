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
  optionId: 32,
  messageField: 200,
  messageNote: 500,
  factCount: 16,
  factKey: 32,
  factValue: 200,
});

/**
 * An action the model proposes: `forward` to the id of a target the operator
 * configured (`[a-z0-9-]{1,32}`; no field takes a number), `select` one of the
 * option ids the application offered for this turn, `send_link` (the
 * application sends the other party a link of its own, when it takes that
 * action at all), `take_message`, or `end`.
 * The message fields are what the caller stated: untrusted data, never
 * instructions, and `callbackNumber` is never dialled.
 */
export type DecisionAction =
  /** `urgent`: the model's own word that it cannot wait. It never says who may be put through. */
  | { type: 'forward'; targetId: string; urgent?: boolean }
  | { type: 'select'; optionId: string }
  | { type: 'booking_reschedule'; optionId: string }
  | { type: 'send_link' }
  | {
      type: 'take_message';
      message: { callerName?: string; callbackNumber?: string; reason?: string; note?: string };
    }
  | { type: 'end'; reason: 'completed' | 'caller_request' | 'no_fit' };

/** Caps on the `thought` field of a decision (PANT-2904). */
export const THOUGHT_CAPS = Object.freeze({
  /** One question for the background brain, in characters. */
  question: 300,
  /** Thought ids in one of `add`, `drop` or `told`. */
  ids: 4,
  /** The name of a new company or subject, in characters. */
  about: 120,
});

/**
 * What this reply does with what the other party said (PANT-3537): answer it now; hold (say so, and ask
 * something useful on the same topic); park it for later; or return to something parked or prepared.
 */
export const FRONT_MOVES = ['answer', 'hold', 'park', 'return'] as const;
export type FrontMove = (typeof FRONT_MOVES)[number];

/**
 * What the front model does with its background thoughts this turn (PANT-2904), only when the
 * conversation has a brain: `ask` starts a new one (a short question in the model's words over the
 * other party's, so untrusted), `add` appends what the other party just said to open ones, `drop`
 * lets go of ones the other party made moot, and `told` names the ready ones this reply brings in.
 * Ids are the engine's own (`t1`, `t2`, ...); an id the engine did not offer is ignored.
 * `about` names the company or subject only when it turned out to be another one than the notes are for:
 * the old notes are then set aside and new ones are made (PANT-3537).
 */
export interface ThoughtDecision {
  move?: FrontMove;
  about?: string | null;
  ask: string | null;
  add?: string[];
  drop?: string[];
  told?: string[];
}

/**
 * One turn's decision: what to say, and an action or `null` to keep talking.
 * `facts` are caller-stated answers keyed by question id: untrusted and
 * capped; the application keeps only keys its screening questions name.
 * `thought` is read only when the conversation has a brain.
 */
export interface TurnDecision {
  say: string;
  action: DecisionAction | null;
  facts?: Record<string, string>;
  thought?: ThoughtDecision | null;
}

const capped = (max: number) => z.string().max(max);

/** What `urgent` on a put-through means, for every model that is asked for it (PANT-4292). */
export const URGENT_MEANS =
  'true when something is broken, somebody is hurt or in danger, money or data is being lost now, or it must be settled within hours; otherwise false.';

/** The strict schema for `DecisionAction`. */
export const ActionSchema: z.ZodType<DecisionAction> = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('forward'),
    targetId: z.string().regex(/^[a-z0-9-]{1,32}$/),
    urgent: z.boolean().optional().meta({ description: URGENT_MEANS }),
  }),
  z.strictObject({
    type: z.literal('select'),
    optionId: z.string().regex(/^[a-z0-9-]{1,32}$/),
  }),
  z.strictObject({
    type: z.literal('booking_reschedule'),
    optionId: z.string().regex(/^[a-z0-9-]{1,32}$/),
  }),
  z.strictObject({ type: z.literal('send_link') }),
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

// No `maxItems`: not every provider's structured output takes it. The engine reads the first
// `THOUGHT_CAPS.ids` of each list and ignores the rest.
const thoughtIds = z
  .array(z.string().regex(/^t[0-9]{1,3}$/))
  .meta({ description: 'Ids of open thoughts, for example t1.' });

const move = z.enum(FRONT_MOVES).meta({
  description:
    'answer: you can answer now. hold: say you are thinking and ask something useful on the same topic. park: say you will come back to it. return: bring back something parked or prepared.',
});
const about = capped(THOUGHT_CAPS.about).nullable().meta({
  description:
    'Only when the company or the subject turned out to be another one than your notes are for: the new one in a few words. Otherwise null.',
});
const thoughtFields = {
  ask: capped(THOUGHT_CAPS.question).nullable().meta({
    description:
      'Something they asked that you cannot answer now, as a short question to think about in the background; never a question for them. Otherwise null.',
  }),
  add: thoughtIds.optional(),
  drop: thoughtIds.optional(),
  told: thoughtIds.optional(),
};

/** The strict schema for `ThoughtDecision`: what the engine accepts. */
export const ThoughtDecisionSchema: z.ZodType<ThoughtDecision> = z.strictObject({
  move: move.optional(),
  about: about.optional(),
  ...thoughtFields,
});

/**
 * What a model is asked for: it must pick a move, and the field may not be null, because a quick model that may
 * say null for the whole of it does. An answer that leaves the move out is still accepted.
 */
const ModelThoughtSchema: z.ZodType<ThoughtDecision> = z
  .strictObject({ move: move.optional(), about: about.optional(), ...thoughtFields })
  .meta({ required: ['move', 'about', 'ask'] });

/** `TurnDecisionSchema` with the `thought` field: what the engine accepts when the conversation has a brain. */
export const ThoughtfulDecisionSchema: z.ZodType<TurnDecision> = z.strictObject({
  facts: FactsSchema.optional(),
  thought: ThoughtDecisionSchema.nullable().optional(),
  ...decisionFields,
});

/** What a model answers: a `TurnDecision` whose `facts` may say `null` for a question without an answer. */
export interface ModelDecision extends Omit<TurnDecision, 'facts'> {
  facts: Record<string, string | null | undefined>;
}

/** With no keys to name, `facts` is a plain record. */
const anyFacts: z.ZodType<ModelDecision> = z.strictObject({ facts: FactsSchema, ...decisionFields });

/**
 * What a model is asked for (`LlmRequest.schema`): a `TurnDecision` with `facts` always present. A
 * small model leaves an optional field out even when it has something to put in it.
 *
 * `factKeys` become one property each. That is what makes facts work on every provider: Claude's
 * structured output has no open objects, so a record reaches it as an object that can hold nothing,
 * and no answer is ever recorded (PANT-2543). The JSON schema asks for every key, `null` when there
 * is no answer; an answer that leaves one out is still accepted, and a key nobody asked for is dropped.
 */
export function modelDecisionSchema(
  factKeys: readonly string[] = [],
  opts: {
    thought?: boolean;
    /**
     * What to say comes before the facts (PANT-4120), so that its first sentence is there while the rest is still being
     * written. The answer is the same object; only a caller that uses the head start asks for this order.
     */
    sayFirst?: boolean;
  } = {},
): z.ZodType<ModelDecision> {
  // With a brain, `thought` comes after the facts and before the action: the model notes, then
  // decides what to think about, then acts and speaks (PANT-2904).
  const withFacts = (facts: z.ZodType<ModelDecision['facts']>): z.ZodType<ModelDecision> => {
    const thought = opts.thought === true ? { thought: ModelThoughtSchema } : {};
    return (
      opts.sayFirst === true
        ? z.strictObject({ ...thought, ...decisionFields, facts })
        : z.strictObject({ facts, ...thought, ...decisionFields })
    ) as z.ZodType<ModelDecision>;
  };
  if (factKeys.length === 0) return opts.thought === true || opts.sayFirst === true ? withFacts(FactsSchema) : anyFacts;
  const value = capped(DECISION_CAPS.factValue).nullish();
  const facts = z.object(Object.fromEntries(factKeys.map((key) => [key, value]))).meta({
    description:
      'What the other party said in answer to each question, in their words; null while they have not said it.',
    required: [...factKeys],
  });
  return withFacts(facts as z.ZodType<ModelDecision['facts']>);
}
