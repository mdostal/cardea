// `calls.recording.stop` (s1-recording-minimum, D26, D27): the operator stops the recording of a
// live call. It goes through the same control as a caller's request, so it is as final: there is
// no operation that starts a recording mid-call. It needs `write` and a confirmation, and its audit
// row names the surface it came through. Changing the recording default is a settings change, not
// this operation.
import { z } from 'zod';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';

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
    'Stop recording a live call: the audio recording stops and no more of the conversation is kept. It cannot be started again.',
  input: stopInput,
  output: stopOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, session_id }) =>
      `Stop recording live call ${session_id} of ${slug}? Recording cannot be started again on this call.`,
    scriptable: true,
  },
  async handler(ctx, { slug, session_id }) {
    if (ctx.services.recording === undefined) {
      throw new OperationError(
        'Recording can only be stopped from the running Cardea service, which holds the live calls; this process runs none.',
      );
    }
    const access = await ctx.services.recording(ctx.home, slug);
    const result = await access.stop(session_id, { via: ctx.via });
    if (result === 'not_live') {
      throw new OperationError(
        `${CALL_NOT_LIVE}: ${slug} has no live call with that id, so there is no recording to stop; run cardea calls live ${slug}.`,
      );
    }
    return { session_id, recording: 'stopped', changed: result === 'stopped' };
  },
};
