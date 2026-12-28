// `calls.live.say`, `.take`, `.release`, `.forward` and `.end` (ui-takeover-ops, D26, D27, D41): the
// operator steers one live call. They are thin: the rules are in src/takeover/, and the running service
// holds the calls, so a process that runs none (the CLI, stdio MCP) sends the control to it (PANT-2787).
//
// - All five need `write`. They are per-call controls, not settings, so none is in the approval-required
//   class; take, forward and end are confirmed instead.
// - say, take and forward are not MCP tools: see src/control/exclusions.ts.
// - A forward names a configured target by its id. No input has a field for a number.
// - A line is input only: no output and no audit row repeats it.
import { z } from 'zod';
import { type TakeoverAccess, type TakeoverActor, TakeoverError } from '../../takeover/types.js';
import { RefusedOperationError, ServiceOnlyError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { inRunningService } from './in-service.js';

const NO_CALLS =
  'A live call can only be steered from the running Cardea service, which holds the live calls; this process runs none.';

const sessionField = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, 'the live session id, from cardea calls live');
const call = { slug: slugField, session_id: sessionField };
const mode = z.enum(['model', 'operator']);

async function steer<T>(
  ctx: OperationContext,
  slug: z.output<typeof slugField>,
  act: (takeover: TakeoverAccess, by: TakeoverActor) => Promise<T>,
): Promise<T> {
  if (ctx.services.takeover === undefined) throw new ServiceOnlyError(NO_CALLS);
  const by: TakeoverActor = {
    via: ctx.via,
    ...(ctx.tokenId === undefined ? {} : { tokenId: ctx.tokenId }),
    ...(ctx.client === undefined ? {} : { client: ctx.client }),
  };
  try {
    return await act(await ctx.services.takeover(ctx.home, slug), by);
  } catch (error) {
    if (error instanceof TakeoverError) throw new RefusedOperationError(`${error.code}: ${error.message}`);
    throw error;
  }
}

const sayInput = z.strictObject({
  ...call,
  // The limit an operator is told about (500 characters) is checked with the line, with its own message.
  line: z.string().max(10_000),
});
const sayOutput = z.strictObject({ session_id: z.string(), spoken: z.literal(true), mode });

export const callsLiveSayOperation: Operation<typeof sayInput, typeof sayOutput> = {
  name: 'calls.live.say',
  description:
    'Say one line to the caller now, word for word, in the voice of the receptionist. The receptionist keeps answering unless you took the conversation.',
  input: sayInput,
  output: sayOutput,
  surfaces: { cli: true, api: true, mcp: false },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, input) {
    if (ctx.services.takeover === undefined) return inRunningService(ctx, callsLiveSayOperation, input, NO_CALLS);
    const { slug, session_id, line } = input;
    const result = await steer(ctx, slug, (takeover, by) => takeover.say(session_id, line, by));
    return { session_id, spoken: true, mode: result.mode };
  },
};

const takeInput = z.strictObject(call);
const modeOutput = z.strictObject({ session_id: z.string(), mode });

export const callsLiveTakeOperation: Operation<typeof takeInput, typeof modeOutput> = {
  name: 'calls.live.take',
  description:
    'Take a live conversation: the receptionist stops answering and you speak with the say control. It goes back by itself after two minutes without a line.',
  input: takeInput,
  output: modeOutput,
  surfaces: { cli: true, api: true, mcp: false },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, session_id }) =>
      `Take live call ${session_id} of ${slug}? The receptionist stops answering until you release it.`,
    scriptable: true,
  },
  async handler(ctx, input) {
    if (ctx.services.takeover === undefined) return inRunningService(ctx, callsLiveTakeOperation, input, NO_CALLS);
    const { slug, session_id } = input;
    await steer(ctx, slug, (takeover, by) => takeover.take(session_id, by));
    return { session_id, mode: 'operator' };
  },
};

export const callsLiveReleaseOperation: Operation<typeof takeInput, typeof modeOutput> = {
  name: 'calls.live.release',
  description: 'Give a taken conversation back to the receptionist, which answers the next thing the caller says.',
  input: takeInput,
  output: modeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, input) {
    if (ctx.services.takeover === undefined) return inRunningService(ctx, callsLiveReleaseOperation, input, NO_CALLS);
    const { slug, session_id } = input;
    await steer(ctx, slug, (takeover, by) => takeover.release(session_id, by));
    return { session_id, mode: 'model' };
  },
};

const forwardInput = z.strictObject({
  ...call,
  target_id: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, 'the id of a configured forward target')
    .optional(),
});
const forwardOutput = z.strictObject({
  session_id: z.string(),
  target_id: z.string(),
  /** True on a channel with no telephony, where nothing is dialed. */
  simulated: z.boolean(),
});

export const callsLiveForwardOperation: Operation<typeof forwardInput, typeof forwardOutput> = {
  name: 'calls.live.forward',
  description:
    'Put a live call through now to a configured forward target, the first one unless target_id names another, even when questions are still open.',
  input: forwardInput,
  output: forwardOutput,
  surfaces: { cli: true, api: true, mcp: false },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, session_id, target_id }) =>
      `Put live call ${session_id} of ${slug} through now to ${
        target_id === undefined ? 'the first configured target' : `the configured target ${target_id}`
      }?`,
    scriptable: true,
  },
  async handler(ctx, input) {
    if (ctx.services.takeover === undefined) return inRunningService(ctx, callsLiveForwardOperation, input, NO_CALLS);
    const { slug, session_id, target_id } = input;
    const result = await steer(ctx, slug, (takeover, by) => takeover.forward(session_id, target_id, by));
    return { session_id, target_id: result.targetId, simulated: result.simulated };
  },
};

const endOutput = z.strictObject({
  session_id: z.string(),
  ended: z.literal(true),
  /** False when the operator had already ended the call. */
  changed: z.boolean(),
});

export const callsLiveEndOperation: Operation<typeof takeInput, typeof endOutput> = {
  name: 'calls.live.end',
  description: 'End a live call now: the caller hears the configured closing line and the call is closed.',
  input: takeInput,
  output: endOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, session_id }) => `End live call ${session_id} of ${slug} now?`,
    scriptable: true,
  },
  async handler(ctx, input) {
    if (ctx.services.takeover === undefined) return inRunningService(ctx, callsLiveEndOperation, input, NO_CALLS);
    const { slug, session_id } = input;
    const result = await steer(ctx, slug, (takeover, by) => takeover.end(session_id, by));
    return { session_id, ended: true, changed: result.changed };
  },
};
