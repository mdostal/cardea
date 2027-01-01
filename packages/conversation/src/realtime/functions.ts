// The closed function set of a speech-to-speech conversation (PANT-2920, D38, proposed D82). A
// model that hears and speaks itself acts only through these seven functions, which are the
// decisions the turn loop already accepts (`DecisionAction`, the `facts` of a decision) plus
// `look_up`. They are decisions, not tools: `maxToolCalls` stays 0, and a call to any other name is
// a `tool_call` the monitor ends the conversation for.
//
// No parameter takes a number or a search: `forward` names a configured target id, and `look_up`
// takes no arguments, because code searches with the caller's own latest words. A declaration is
// plain JSON schema, so a runtime hands it to its model as it is.
import { z } from 'zod';
import { DECISION_CAPS, URGENT_MEANS } from '../loop/actions.js';

/** The names a speech-to-speech model may call. A closed list: anything else ends the conversation. */
export const REALTIME_FUNCTION_NAMES = Object.freeze([
  'forward',
  'select',
  'booking_reschedule',
  'send_link',
  'take_message',
  'end',
  'note_answer',
  'look_up',
] as const);

export type RealtimeFunctionName = (typeof REALTIME_FUNCTION_NAMES)[number];

/** One function as a runtime declares it to its model: a name, a description and a JSON schema. */
export interface RealtimeFunctionDeclaration {
  readonly name: RealtimeFunctionName;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
}

const text = (description: string, maxLength: number) => ({ type: 'string', description, maxLength });
const params = (properties: Record<string, unknown>, required: readonly string[] = []) => ({
  type: 'object',
  properties,
  required: [...required],
  additionalProperties: false,
});

const deepFreeze = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null) {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
};

/** The declarations, in the order of `REALTIME_FUNCTION_NAMES`. Deeply frozen. */
export const REALTIME_FUNCTIONS: readonly RealtimeFunctionDeclaration[] = deepFreeze([
  {
    name: 'forward',
    description: 'Put the caller through to one of the configured forward targets, by its id. Never a phone number.',
    parameters: params(
      {
        targetId: { type: 'string', description: 'A configured forward target id.', pattern: '^[a-z0-9-]{1,32}$' },
        urgent: { type: 'boolean', description: URGENT_MEANS },
      },
      ['targetId'],
    ),
  },
  {
    name: 'select',
    description: 'Choose one of the option ids offered on this turn, for example a free time.',
    parameters: params(
      { optionId: { type: 'string', description: 'An offered option id.', pattern: '^[a-z0-9-]{1,32}$' } },
      ['optionId'],
    ),
  },
  {
    name: 'booking_reschedule',
    description:
      'Move the caller’s own booking to one of the option ids offered on this turn, for example a free time.',
    parameters: params(
      { optionId: { type: 'string', description: 'An offered option id.', pattern: '^[a-z0-9-]{1,32}$' } },
      ['optionId'],
    ),
  },
  {
    name: 'send_link',
    description: 'Send the caller a link to book a time themselves.',
    parameters: params({}),
  },
  {
    name: 'take_message',
    description: 'Take a message for the person the caller wants, then end the call.',
    parameters: params({
      callerName: text("The caller's name, as they said it.", DECISION_CAPS.messageField),
      callbackNumber: text(
        'The number the caller asked to be called back on. Never dialled.',
        DECISION_CAPS.messageField,
      ),
      reason: text('Why the caller is calling, in their words.', DECISION_CAPS.messageField),
      note: text('Anything else the caller asked to pass on.', DECISION_CAPS.messageNote),
    }),
  },
  {
    name: 'end',
    description: 'End the call.',
    parameters: params({ reason: { type: 'string', enum: ['completed', 'caller_request', 'no_fit'] } }, ['reason']),
  },
  {
    name: 'note_answer',
    description: "Record the caller's answer to one of the screening questions, by the question's id.",
    parameters: params(
      {
        questionId: text('The id of the screening question.', DECISION_CAPS.factKey),
        value: text('The answer, in the words the caller used.', DECISION_CAPS.factValue),
      },
      ['questionId', 'value'],
    ),
  },
  {
    name: 'look_up',
    description:
      "Look up what the receptionist may tell callers about what the caller just asked. It searches with the caller's own words; it takes no arguments.",
    parameters: params({}),
  },
]);

/** The strict argument schema of each function. The target of a `forward` is checked against the configured ones. */
export const REALTIME_ARGUMENTS = Object.freeze({
  forward: z.strictObject({ targetId: z.string().regex(/^[a-z0-9-]{1,32}$/), urgent: z.boolean().optional() }),
  select: z.strictObject({ optionId: z.string().regex(/^[a-z0-9-]{1,32}$/) }),
  booking_reschedule: z.strictObject({ optionId: z.string().regex(/^[a-z0-9-]{1,32}$/) }),
  send_link: z.strictObject({}),
  take_message: z.strictObject({
    callerName: z.string().max(DECISION_CAPS.messageField).optional(),
    callbackNumber: z.string().max(DECISION_CAPS.messageField).optional(),
    reason: z.string().max(DECISION_CAPS.messageField).optional(),
    note: z.string().max(DECISION_CAPS.messageNote).optional(),
  }),
  end: z.strictObject({ reason: z.enum(['completed', 'caller_request', 'no_fit']) }),
  note_answer: z.strictObject({
    questionId: z.string().min(1).max(DECISION_CAPS.factKey),
    value: z.string().min(1).max(DECISION_CAPS.factValue),
  }),
  look_up: z.strictObject({}),
});

/** Whether a name is one of the closed set. */
export const isRealtimeFunction = (name: unknown): name is RealtimeFunctionName =>
  typeof name === 'string' && (REALTIME_FUNCTION_NAMES as readonly string[]).includes(name);
