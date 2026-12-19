// `calls.recording.stop` (s1-recording-minimum) and `calls.recording.start` (ui-recording-toggle;
// D26, D27): the operator stops or starts the recording of a live call. A start speaks the
// announcement first, and is refused for the rest of the call once the caller asked to stop. Both need
// `write` and a confirmation, and the audit row names the surface. Neither touches the recording
// default, which is a settings change that needs approval. The start is not an MCP tool
// (src/control/exclusions.ts). A process that holds no calls (the CLI, stdio MCP) sends either to the
// running service (PANT-2787).
import { z } from 'zod';
import { RecordingStopError } from '../../recording/control.js';
import { RecordingStartError } from '../../recording/operator-start.js';
import { TakeoverError } from '../../takeover/types.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';
import { inRunningService } from './in-service.js';

const stopInput = z.strictObject({
  slug: slugField,
  session_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, 'the live session id, from cardea calls live'),
});
const stopOutput = z.strictObject({
  session_id: z.string(),
  recording: z.literal('stopped'),
  /** False when recording had already been stopped. */
  changed: z.boolean(),
});

/** The code a stop for a call that is not live fails with. */
export const CALL_NOT_LIVE = 'call_not_live';

export const callsRecordingStopOperation: Operation<typeof stopInput, typeof stopOutput> = {
  name: 'calls.recording.stop',
  description:
    'Stop recording a live call: the audio recording stops and no more of the conversation is kept, until you start it again.',
  input: stopInput,
  output: stopOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, session_id }) =>
      `Stop recording live call ${session_id} of ${slug}? Nothing said after this is kept unless you start recording again.`,
    scriptable: true,
  },
  async handler(ctx, input) {
    if (ctx.services.recording === undefined) {
      return inRunningService(
        ctx,
        callsRecordingStopOperation,
        input,
        'Recording can only be stopped from the running Cardea service, which holds the live calls; this process runs none.',
      );
    }
    const { slug, session_id } = input;
    const access = await ctx.services.recording(ctx.home, slug);
    const result = await access.stop(session_id, { via: ctx.via }).catch((error) => {
      if (error instanceof RecordingStopError) {
        throw new RefusedOperationError(`carrier_unconfirmed: ${error.message}`);
      }
      throw error;
    });
    // Fixed words, so the operator API, and the CLI and stdio MCP that ask it, pass them on (PANT-2787).
    if (result === 'not_live') {
      throw new RefusedOperationError(
        `${CALL_NOT_LIVE}: this receptionist has no live call with that id, so there is no recording to stop; run cardea calls live.`,
      );
    }
    return { session_id, recording: 'stopped', changed: result === 'stopped' };
  },
};

const startOutput = z.strictObject({ session_id: z.string(), recording: z.literal('recording') });

export const callsRecordingStartOperation: Operation<typeof stopInput, typeof startOutput> = {
  name: 'calls.recording.start',
  description:
    'Start recording a live call: the caller hears the recording announcement, then the audio recording starts. Refused when the caller asked not to be recorded.',
  input: stopInput,
  output: startOutput,
  surfaces: { cli: true, api: true, mcp: false },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, session_id }) =>
      `Start recording live call ${session_id} of ${slug}? The caller hears the recording announcement first.`,
    scriptable: true,
  },
  async handler(ctx, input) {
    if (ctx.services.recording === undefined) {
      return inRunningService(
        ctx,
        callsRecordingStartOperation,
        input,
        'Recording can only be started from the running Cardea service, which holds the live calls; this process runs none.',
      );
    }
    const { slug, session_id } = input;
    try {
      await (await ctx.services.recording(ctx.home, slug)).start(session_id, { via: ctx.via });
    } catch (error) {
      if (error instanceof RecordingStartError || error instanceof TakeoverError) {
        throw new RefusedOperationError(`${error.code}: ${error.message}`);
      }
      throw error;
    }
    return { session_id, recording: 'recording' };
  },
};
