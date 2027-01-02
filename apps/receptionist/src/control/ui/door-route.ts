// What an install says to the shared page for several companies, the door (PANT-4908, D250, D251). Trust rules:
// - without a joined key the routes answer 404, as an install that has no such thing;
// - the credential is `Authorization: Door <key>`, 32 random bytes of which the home keeps the digest; it opens and
//   ends browser sessions under a device's number and says the company's name, and nothing else. It is a wrong token
//   on every other route, and a browser's token is a wrong key here;
// - wrong keys have a limit of their own; the right key is never slowed down by somebody else's wrong ones;
// - such a session is never admin and is marked, so nothing it asks counts as this computer (this-computer.ts);
// - each opening and ending is recorded with the session's number and the device's label, never a key or a token.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { version } from '../../core/version.js';
import { DOOR_DEVICE, isDoorKey, readDoorKey } from '../../home/door-key.js';
import { dropDoorKey, endDoorSession, openDoorSession, storeDoorKey } from '../../home/door-sessions.js';
import { installName } from '../../home/installs-list.js';
import type { HomePath } from '../../home/resolve.js';
import { UI_DEVICE_LABEL } from '../../home/token.js';
import type { OpenRoute } from '../../http/operator.js';
import { apiError } from '../api/errors.js';
import { recordOperationAudit } from '../audit.js';
import { DEFAULT_FAILED_AUTH_LIMIT, TokenBucketLimiter } from '../guards.js';

export const DOOR_SESSION_ROUTE = '/api/v1/door/session';
export const DOOR_SESSION_END_ROUTE = '/api/v1/door/session/end';
export const DOOR_HELLO_ROUTE = '/api/v1/door/hello';

const reason =
  'for the shared page of several companies: 404 unless this install joined one, then the key it joined with is the credential, compared by digest and rate limited; it opens and ends browser sessions and nothing else';
export const DOOR_OPEN_ROUTES: readonly OpenRoute[] = [
  DOOR_SESSION_ROUTE,
  DOOR_SESSION_END_ROUTE,
  DOOR_HELLO_ROUTE,
].map((url) => ({ url, reason }));

const device = z.string().regex(DOOR_DEVICE);
const openBody = z.strictObject({ device, label: z.string().regex(UI_DEVICE_LABEL) });
const endBody = z.strictObject({ device });
const SCHEME = /^Door ([A-Za-z0-9_-]{1,128})$/;

/** Joins this install to the holder of `key`, and records it. */
export async function joinDoor(home: HomePath, key: string): Promise<void> {
  storeDoorKey(home, key);
  await recordOperationAudit({ home, operation: 'door.join', via: 'cli' });
}

/** Takes the key away: every session of the shared page ends at once. False when this install had not joined. */
export async function leaveDoor(home: HomePath): Promise<boolean> {
  const ended = dropDoorKey(home);
  if (ended === undefined) return false;
  for (const { id, device: label } of ended)
    await recordOperationAudit({ home, operation: 'door.session.end', via: 'cli', tokenId: id, client: label });
  await recordOperationAudit({ home, operation: 'door.leave', via: 'cli' });
  return true;
}

export interface DoorRouteDeps {
  home: HomePath;
  receptionists(): Promise<{ slug: string; brand: string }[]>;
  clock?: () => number;
}

export function registerDoorRoutes(app: FastifyInstance, deps: DoorRouteDeps): void {
  const { home } = deps;
  const clock = deps.clock ?? Date.now;
  const wrongKeys = new TokenBucketLimiter(DEFAULT_FAILED_AUTH_LIMIT, 60_000, clock);

  /** Before the body is read: not joined is 404, a wrong key 401. */
  const onRequest = async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
    const kept = readDoorKey(home);
    if (kept.digest === undefined) return reply.code(404).send({ error: 'not_found' });
    const presented = SCHEME.exec(request.headers.authorization ?? '')?.[1];
    if (presented !== undefined && isDoorKey(kept, presented)) return undefined;
    return apiError(reply, wrongKeys.take('door').allowed ? 'unauthorized' : 'rate_limited');
  };
  const options = { bodyLimit: 1024, onRequest };

  app.post(DOOR_SESSION_ROUTE, options, async (request, reply) => {
    const body = openBody.safeParse(request.body);
    if (!body.success) return apiError(reply, 'invalid_input');
    const { device: number, label } = body.data;
    const receptionists = (await deps.receptionists()).map(({ slug }) => slug);
    const opened = openDoorSession(home, { device: number, label, receptionists }, new Date(clock()));
    if (opened === 'device_removed')
      return apiError(reply, 'device_removed', "This device was removed on this company's own page.");
    if (opened === 'not_joined') return reply.code(404).send({ error: 'not_found' });
    if (opened === 'taken') return apiError(reply, 'forbidden');
    const { token, session } = opened;
    await recordOperationAudit({
      home,
      operation: 'door.session.open',
      via: 'api',
      tokenId: session.id,
      client: session.device,
    });
    return { token, id: session.id, expires_at: session.expiresAt };
  });

  app.post(DOOR_SESSION_END_ROUTE, options, async (request, reply) => {
    const body = endBody.safeParse(request.body);
    if (!body.success) return apiError(reply, 'invalid_input');
    const ended = endDoorSession(home, body.data.device, new Date(clock()));
    if (ended !== undefined)
      await recordOperationAudit({
        home,
        operation: 'door.session.end',
        via: 'api',
        tokenId: ended.id,
        client: ended.device,
      });
    return { ok: true };
  });

  app.get(DOOR_HELLO_ROUTE, { onRequest }, async () => {
    const names = (await deps.receptionists()).map(({ brand }) => installName(brand));
    return { name: names.find((name) => name !== undefined) ?? '', version };
  });
}
