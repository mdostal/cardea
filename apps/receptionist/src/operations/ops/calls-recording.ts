// `calls.recording.stop` (s1-recording-minimum) and `calls.recording.start` (ui-recording-toggle;
// D26, D27): the operator stops or starts the recording of a live call. A start speaks the
// announcement first, and is refused for the rest of the call once the caller asked to stop. Both need
// `write` and a confirmation, and the audit row names the surface. Neither touches the recording
// default, which is a settings change that needs approval. The start is not an MCP tool
// (src/control/exclusions.ts). A process that holds no calls (the CLI, stdio MCP) sends either to the
// running service (PANT-2787).
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { RecordingStopError } from '../../recording/control.js';
import { RecordingStartError } from '../../recording/operator-start.js';
import { CallRecorderError } from '../../recording/twilio-recorder.js';
import { TakeoverError } from '../../takeover/types.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import { maySeeSensitive, type Operation } from '../types.js';
import { slugField } from './fields.js';
import { inRunningService } from './in-service.js';
import { recordIdField } from './records.js';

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

const fetchInput = z.strictObject({
  id: recordIdField,
  /** Optional on the CLI when the install has one receptionist. */
  slug: slugField.optional(),
  out: z
    .string()
    .min(1)
    .max(4096)
    .refine((path) => !path.includes('\0') && path.trim().length > 0, 'a file path'),
});
const fetchOutput = z.strictObject({ call_id: z.string(), file: z.string(), bytes: z.number().int().nonnegative() });

/**
 * `calls.recording.fetch` (s7-recording-playback): writes a phone call's recording, streamed from the
 * carrier with the key from the secret store, to a private file the operator names. Terminal only: the
 * API and MCP have the exclusion in src/control/exclusions.ts, and the operator UI plays the recording
 * through the operator listener's playback route instead.
 */
export const callsRecordingFetchOperation: Operation<typeof fetchInput, typeof fetchOutput> = {
  name: 'calls.recording.fetch',
  description: "Save a phone call's recording, streamed from the carrier, to a file. Requires read_sensitive.",
  input: fetchInput,
  output: fetchOutput,
  surfaces: { cli: true, api: false, mcp: false },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { id, slug, out }) {
    if (!maySeeSensitive(ctx)) throw new OperationError('calls.recording.fetch needs the read_sensitive scope.');
    if (ctx.services.recordingPlayback === undefined) {
      throw new OperationError('This Cardea build has no recording playback; update Cardea.');
    }
    if (!slug) {
      if (ctx.via !== 'cli') throw new OperationError('Specify the receptionist slug.');
      const rows = await ctx.services.listReceptionists(ctx.home);
      if (rows.length !== 1) throw new OperationError('Specify the receptionist with --slug <slug>.');
      slug = slugField.parse(rows[0]?.slug);
    }
    const play = await ctx.services.recordingPlayback(ctx.home, slug, id).catch((error: unknown) => {
      if (error instanceof CallRecorderError) {
        throw new OperationError(
          error.kind === 'not_configured'
            ? 'The carrier credentials are not set up; run cardea setup.'
            : `The carrier did not send the recording (${error.kind}).`,
        );
      }
      throw error;
    });
    if (play.kind === 'no_call') throw new OperationError('No such call for this receptionist.');
    if (play.kind === 'no_audio') throw new OperationError('This call has no recording: only its transcript was kept.');
    if (play.kind === 'no_player') throw new OperationError("This receptionist's carrier cannot play recordings back.");
    const target = resolve(out);
    await mkdir(dirname(target), { recursive: true });
    let bytes = 0;
    const counted = Readable.fromWeb(play.audio.body as never).map((chunk: Buffer) => {
      bytes += chunk.byteLength;
      return chunk;
    });
    await pipeline(counted, createWriteStream(target, { mode: 0o600 }));
    return { call_id: id, file: target, bytes };
  },
};
