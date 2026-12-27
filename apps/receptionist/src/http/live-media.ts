// The live camera route (s20-camera-mirror): `GET /api/live/:session/camera` answers the latest copy of
// the character's meeting camera, as the people in the meeting see it now, to the operator UI's live view.
// The live voice route (s20-voice-listen): `GET /api/live/:session/voice` streams the character's
// outgoing voice (Opus in WebM) as it speaks, and ends when the conversation does.
//
// Trust rules: it is mounted on the operator listener only, never on the public one, and like every
// route there it is closed behind the bearer token taken from the Authorization header. A caller also
// needs `read_sensitive` (403 without it) and the conversation's receptionist (404 without it, as for a
// conversation that has no picture). It is not an operation: a picture has no place in the API's JSON
// envelope or in MCP, and the exclusion is written in control/exclusions.ts (`calls.live.camera`). The
// frame comes from memory only (`live-media/index.ts`); nothing is written, cached by the browser, or logged.
// The voice route follows the same rules (`calls.live.voice`): each chunk is written to the response and
// dropped, and a listener that cannot keep up is ended rather than buffered.
//
// `GET /api/live/:session/room` (s20-room-picture) sits beside it under the same rules and its own written
// exclusion (`calls.live.room`). It answers the latest room picture, drawn only from the tiles the page may
// show; with `meetings.room_picture` `off` there is none, and it answers 404.
import { PassThrough } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { EVENT_ID_PATTERN } from '../events/types.js';
import { type LiveMedia, VOICE_BACKLOG_MAX_BYTES, VOICE_CONTENT_TYPE } from '../live-media/index.js';
import { callerOf } from './auth.js';
import type { OperatorRouteMount } from './operator.js';

export const LIVE_CAMERA_ROUTE = '/api/live/:session/camera';
export const LIVE_VOICE_ROUTE = '/api/live/:session/voice';
export const LIVE_ROOM_ROUTE = '/api/live/:session/room';

/** Whether the caller may see live pictures at all, and of which receptionists. */
function reachOf(request: Parameters<typeof callerOf>[0]): 'all' | readonly string[] | undefined {
  const caller = callerOf(request);
  if (caller === undefined) return undefined;
  if (caller.kind === 'operator') return 'all';
  if (!(caller.scopes as readonly string[]).includes('read_sensitive')) return undefined;
  return caller.receptionists;
}

/** The camera, room and voice routes for the operator listener; they need the token like every closed route there. */
export function liveMediaMount(deps: {
  media: Pick<LiveMedia, 'camera'> & Partial<Pick<LiveMedia, 'room' | 'voice'>>;
}): OperatorRouteMount {
  const picture = (
    app: FastifyInstance,
    route: string,
    latest: (sessionId: string) => ReturnType<LiveMedia['camera']>,
  ) =>
    app.get<{ Params: { session: string } }>(route, async (request, reply) => {
      const sessionId = request.params.session;
      if (!EVENT_ID_PATTERN.test(sessionId)) return reply.code(404).send({ error: 'not_found' });
      const reach = reachOf(request);
      if (reach === undefined) return reply.code(403).send({ error: 'forbidden' });
      const live = latest(sessionId);
      // A conversation of a receptionist the caller cannot reach answers like one that does not exist.
      if (live === undefined || (reach !== 'all' && !reach.includes(live.scopeId))) {
        return reply.code(404).send({ error: 'not_found' });
      }
      return reply
        .code(200)
        .header('content-type', 'image/jpeg')
        .header('cache-control', 'no-store')
        .header('x-content-type-options', 'nosniff')
        .header('content-disposition', 'inline')
        .send(Buffer.from(live.frame.jpeg));
    });
  return {
    openRoutes: [],
    register(app: FastifyInstance) {
      picture(app, LIVE_CAMERA_ROUTE, (sessionId) => deps.media.camera(sessionId));
      picture(app, LIVE_ROOM_ROUTE, (sessionId) => deps.media.room?.(sessionId));
      // A listener's stream lasts as long as the conversation: the listener closing ends them first.
      const streams = new Set<() => void>();
      app.addHook('preClose', async () => {
        for (const end of [...streams]) end();
      });
      app.get<{ Params: { session: string } }>(LIVE_VOICE_ROUTE, async (request, reply) => {
        const sessionId = request.params.session;
        if (!EVENT_ID_PATTERN.test(sessionId)) return reply.code(404).send({ error: 'not_found' });
        const reach = reachOf(request);
        if (reach === undefined) return reply.code(403).send({ error: 'forbidden' });
        const voice = deps.media.voice?.(sessionId);
        if (voice === undefined || (reach !== 'all' && !reach.includes(voice.scopeId))) {
          return reply.code(404).send({ error: 'not_found' });
        }
        const out = new PassThrough();
        let stop = () => {};
        const end = () => {
          streams.delete(end);
          stop();
          if (!out.writableEnded) out.end();
        };
        streams.add(end);
        stop = voice.listen({
          chunk(bytes) {
            if (out.writableEnded) return;
            // A listener this far behind hears nothing live any more: end it rather than hold its sound.
            if (out.writableLength > VOICE_BACKLOG_MAX_BYTES) return end();
            out.write(Buffer.from(bytes));
          },
          end,
        });
        request.raw.once('close', end);
        return reply
          .code(200)
          .header('content-type', VOICE_CONTENT_TYPE)
          .header('cache-control', 'no-store')
          .header('x-content-type-options', 'nosniff')
          .header('content-disposition', 'inline')
          .send(out);
      });
    },
  };
}
