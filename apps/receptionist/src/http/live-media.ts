// The live camera route (s20-camera-mirror): `GET /api/live/:session/camera` answers the latest copy of
// the character's meeting camera, as the people in the meeting see it now, to the operator UI's live view.
//
// Trust rules: it is mounted on the operator listener only, never on the public one, and like every
// route there it is closed behind the bearer token taken from the Authorization header. A caller also
// needs `read_sensitive` (403 without it) and the conversation's receptionist (404 without it, as for a
// conversation that has no picture). It is not an operation: a picture has no place in the API's JSON
// envelope or in MCP, and the exclusion is written in control/exclusions.ts (`calls.live.camera`). The
// frame comes from memory only (`live-media/index.ts`); nothing is written, cached by the browser, or logged.
//
// `GET /api/live/:session/room` (s20-room-picture) sits beside it under the same rules and its own written
// exclusion (`calls.live.room`). It answers the latest room picture, drawn only from the tiles the page may
// show; with `meetings.room_picture` `off` there is none, and it answers 404.
import type { FastifyInstance } from 'fastify';
import { EVENT_ID_PATTERN } from '../events/types.js';
import type { LiveMedia } from '../live-media/index.js';
import { callerOf } from './auth.js';
import type { OperatorRouteMount } from './operator.js';

export const LIVE_CAMERA_ROUTE = '/api/live/:session/camera';
export const LIVE_ROOM_ROUTE = '/api/live/:session/room';

/** Whether the caller may see live pictures at all, and of which receptionists. */
function reachOf(request: Parameters<typeof callerOf>[0]): 'all' | readonly string[] | undefined {
  const caller = callerOf(request);
  if (caller === undefined) return undefined;
  if (caller.kind === 'operator') return 'all';
  if (!(caller.scopes as readonly string[]).includes('read_sensitive')) return undefined;
  return caller.receptionists;
}

/** The camera and room routes for the operator listener; they need the token like every closed route there. */
export function liveMediaMount(deps: { media: Pick<LiveMedia, 'camera' | 'room'> }): OperatorRouteMount {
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
      picture(app, LIVE_ROOM_ROUTE, (sessionId) => deps.media.room(sessionId));
    },
  };
}
