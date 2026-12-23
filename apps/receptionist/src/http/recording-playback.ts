// The recording playback route (s7-recording-playback): `GET /api/v1/calls/:slug/:id/recording` streams
// a phone call's audio from the carrier to the operator UI's player and to nothing else.
//
// Trust rules: it is mounted on the operator listener only, never on the public one, and like every
// route there it is closed behind the bearer token taken from the Authorization header. A caller also
// needs `read_sensitive` and the receptionist; without either the answer is 403 and the carrier is not
// asked. It is not an operation: binary audio has no place in the API's JSON envelope or in MCP, and
// the exclusion is written in control/exclusions.ts (`calls.recording`). A range request answers 206
// with that range, also when the carrier sent the whole recording: the bytes are then sliced in memory,
// never written to disk. Nothing the caller or the carrier sent reaches a log line.
import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { HomePath } from '../home/resolve.js';
import type { RecordingAudio } from '../recording/host.js';
import type { PlayOptions, RecordingPlay } from '../recording/playback.js';
import { BYTE_RANGE, CallRecorderError } from '../recording/twilio-recorder.js';
import { parseSlug, type Slug } from '../store/slug.js';
import { callerOf } from './auth.js';
import type { OperatorRouteMount } from './operator.js';

export const RECORDING_PLAYBACK_ROUTE = '/api/v1/calls/:slug/:id/recording';

/** The largest whole recording sliced in memory for a range the carrier did not answer itself. */
export const MAX_SLICED_BYTES = 64 * 1024 * 1024;

const CALL_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export interface RecordingPlaybackRouteDeps {
  home: HomePath;
  play(home: HomePath, slug: Slug, callId: string, opts: PlayOptions): Promise<RecordingPlay>;
}

/** True when the caller may hear the recordings of receptionist `slug`. */
function mayPlay(request: Parameters<typeof callerOf>[0], slug: string): boolean {
  const caller = callerOf(request);
  if (caller === undefined) return false;
  if (caller.kind === 'operator') return true;
  const receptionists: 'all' | readonly string[] = caller.receptionists;
  return (
    (caller.scopes as readonly string[]).includes('read_sensitive') &&
    (receptionists === 'all' || receptionists.includes(slug))
  );
}

/** `bytes=a-b` as offsets into `total` bytes; undefined when it cannot be met. */
function rangeOf(header: string, total: number): { start: number; end: number } | undefined {
  const match = BYTE_RANGE.exec(header);
  if (match === null) return undefined;
  const [, first = '', last = ''] = match;
  if (first === '' && last === '') return undefined;
  if (first === '') {
    const suffix = Number(last);
    if (suffix === 0 || total === 0) return undefined;
    return { start: Math.max(0, total - suffix), end: total - 1 };
  }
  const start = Number(first);
  const end = last === '' ? total - 1 : Math.min(Number(last), total - 1);
  return start > end || start >= total ? undefined : { start, end };
}

async function readAll(body: ReadableStream<Uint8Array>): Promise<Buffer | undefined> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = body.getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    size += next.value.byteLength;
    if (size > MAX_SLICED_BYTES) {
      await reader.cancel().catch(() => {});
      return undefined;
    }
    chunks.push(next.value);
  }
  return Buffer.concat(chunks);
}

async function sendAudio(reply: FastifyReply, audio: RecordingAudio, range: string | undefined) {
  reply.header('content-type', audio.contentType).header('accept-ranges', 'bytes');
  reply.header('x-content-type-options', 'nosniff').header('content-disposition', 'inline');
  if (audio.status === 206 || range === undefined) {
    if (audio.contentLength !== undefined) reply.header('content-length', String(audio.contentLength));
    if (audio.status === 206 && audio.contentRange !== undefined) reply.header('content-range', audio.contentRange);
    return reply.code(audio.status).send(Readable.fromWeb(audio.body as never));
  }
  // The carrier sent the whole recording for a range: the range is cut out here, in memory.
  const whole = await readAll(audio.body);
  if (whole === undefined) return reply.code(502).send({ error: 'carrier_unavailable' });
  const wanted = rangeOf(range, whole.byteLength);
  if (wanted === undefined) {
    return reply.code(416).header('content-range', `bytes */${whole.byteLength}`).send();
  }
  return reply
    .code(206)
    .header('content-range', `bytes ${wanted.start}-${wanted.end}/${whole.byteLength}`)
    .header('content-length', String(wanted.end - wanted.start + 1))
    .send(whole.subarray(wanted.start, wanted.end + 1));
}

/** The playback route for the operator listener; it needs the token like every closed route there. */
export function recordingPlaybackMount(deps: RecordingPlaybackRouteDeps): OperatorRouteMount {
  return {
    openRoutes: [],
    register(app: FastifyInstance) {
      app.get<{ Params: { slug: string; id: string } }>(RECORDING_PLAYBACK_ROUTE, async (request, reply) => {
        const slug = parseSlug(request.params.slug);
        if (!slug.ok || !CALL_ID.test(request.params.id)) return reply.code(404).send({ error: 'not_found' });
        if (!mayPlay(request, slug.slug)) return reply.code(403).send({ error: 'forbidden' });
        // Several ranges, or something else, are not passed on: the whole recording is sent instead.
        const header = request.headers.range;
        const range = typeof header === 'string' && BYTE_RANGE.test(header.trim()) ? header.trim() : undefined;
        const aborted = new AbortController();
        request.raw.once('close', () => aborted.abort());
        let play: RecordingPlay;
        try {
          play = await deps.play(deps.home, slug.slug, request.params.id, {
            ...(range === undefined ? {} : { range }),
            signal: aborted.signal,
          });
        } catch (error) {
          if (!(error instanceof CallRecorderError)) throw error;
          request.log.warn({ route: RECORDING_PLAYBACK_ROUTE, kind: error.kind }, 'a recording could not be played');
          if (error.kind === 'not_configured') return reply.code(503).send({ error: 'carrier_not_configured' });
          if (error.kind === 'invalid') return reply.code(404).send({ error: 'not_found' });
          return reply.code(502).send({ error: error.kind === 'refused' ? 'carrier_refused' : 'carrier_unavailable' });
        }
        if (play.kind === 'no_call') return reply.code(404).send({ error: 'not_found' });
        if (play.kind === 'no_audio') return reply.code(404).send({ error: 'no_audio' });
        if (play.kind === 'no_player') return reply.code(501).send({ error: 'no_player' });
        return sendAudio(reply, play.audio, range);
      });
    },
  };
}
