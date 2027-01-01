import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyPluginAsync,
  type FastifyReply,
  LogController,
} from 'fastify';
import type { Logger } from 'pino';
import {
  bearerAuthorizer,
  type EventStreams,
  registerEventsStreamRoute,
  type StreamAuthorize,
} from '../control/events-stream/index.js';
import { type BearerAuthOptions, type BearerResolvers, registerBearerAuth } from './auth.js';
import { registerHealthRoute } from './routes/health.js';
import { registerStatusRoute, type StatusRouteDeps } from './routes/status.js';

export interface OperatorServerOptions {
  version: string;
  host: string;
  port: number;
  logger: Logger;
  /**
   * The routes behind the operator token. With it the listener serves `GET /api/v1/status` and
   * checks the bearer token on every route but `/health`; without it the listener serves `/health` only.
   */
  api?: StatusRouteDeps & {
    readToken(): Promise<string>;
    resolveBearer?: BearerAuthOptions['resolveBearer'];
  };
  control?: FastifyPluginAsync;
  /**
   * The operator UI (ui-auth-session), built by the composition root: its routes, the ones of them
   * that need no token, and the `ui` token resolver. Only with `api`; the public server has no such option.
   */
  ui?: OperatorUiMount;
  /**
   * The operator address check (D92): the route that answers a one-time nonce to the address being
   * checked. Only with `api`, and never on the public listener, so an address that reaches anything
   * but this listener fails the check.
   */
  addressCheck?: OperatorRouteMount;
  /**
   * The certificate question of the web server on this machine (PANT-2886): yes for the install's own public name.
   * Only with `api`, and never on the public listener.
   */
  certificateGate?: OperatorRouteMount;
  /**
   * Recording playback (s7-recording-playback): streams a phone call's audio from the carrier to the
   * operator UI. Only with `api`, behind the token, and never on the public listener.
   */
  recordings?: OperatorRouteMount;
  /**
   * The live camera route (s20-camera-mirror): the latest copy of the character's meeting camera, from
   * memory, to the operator UI's live view. Only with `api`, behind the token, and never on the public listener.
   */
  liveMedia?: OperatorRouteMount;
  /**
   * The character model route (PANT-3421): a character's 3D model as one self-contained GLB, for the
   * operator UI's live face. Only with `api`, behind the token, and never on the public listener.
   */
  characterModels?: OperatorRouteMount;
  /**
   * The conversation event stream (`GET /api/v1/events/stream`), mounted only together with `api`.
   * `authorize` defaults to the tokens of this listener: the operator token, token records and browser
   * sessions, each with the scopes and receptionists of its record.
   */
  events?: { streams: EventStreams; authorize?: StreamAuthorize; recheckMs?: number };
}

/** A route that needs no bearer token, and why. */
export interface OpenRoute {
  url: string;
  reason: string;
}

/** Routes the composition root adds to the operator listener, with those of them that need no token. */
export interface OperatorRouteMount {
  openRoutes: readonly OpenRoute[];
  register(app: FastifyInstance): void;
}

export interface OperatorUiMount {
  openRoutes: readonly OpenRoute[];
  resolveUiToken: NonNullable<BearerAuthOptions['resolveUiToken']>;
  register(app: FastifyInstance): void;
}

/** The route that needs no token on every operator listener. */
const OPEN_ROUTES: readonly OpenRoute[] = [
  { url: '/health', reason: 'the liveness probe: answers {"status":"ok"} and the version, nothing else' },
];

const openLists = new WeakMap<FastifyInstance, readonly OpenRoute[]>();

/** The routes of `server` that need no bearer token, with their reasons; the route inventory test reads it. */
export function openOperatorRoutes(server: FastifyInstance): OpenRoute[] {
  return [...(openLists.get(server) ?? [])];
}

export interface RouteEntry {
  method: string;
  url: string;
}

const inventories = new WeakMap<FastifyInstance, RouteEntry[]>();

/** Every route the operator listener serves, sorted; the route snapshot test compares it. */
export function operatorRoutes(server: FastifyInstance): RouteEntry[] {
  return [...(inventories.get(server) ?? [])].sort(
    (a, b) => a.url.localeCompare(b.url) || a.method.localeCompare(b.method),
  );
}

function notFound(reply: FastifyReply): FastifyReply {
  return reply.code(404).send({ error: 'not_found' });
}

/**
 * Builds the operator listener; the caller listens on `host` and `port`. Trust rule: this instance
 * serves operator routes only, and anything else, `/public/*` and `/webhooks/*` included,
 * is a 404 that does not repeat the request. Fastify's own request log is off because it writes the
 * whole URL, and a token put in a query string must not reach a log; the line written here holds
 * the method, the matched route and the status.
 */
export function createOperatorServer(opts: OperatorServerOptions): FastifyInstance {
  // Widened so the instance carries Fastify's default logger type and matches the FastifyInstance return type.
  const loggerInstance: FastifyBaseLogger = opts.logger;
  const server = Fastify({
    loggerInstance,
    logController: new LogController({ disableRequestLogging: true }),
    exposeHeadRoutes: false,
    // Otherwise one kept connection or open stream holds up a stop or restart for more than a minute.
    forceCloseConnections: true,
    frameworkErrors: (_error, _request, reply) => notFound(reply),
  });

  const inventory: RouteEntry[] = [];
  inventories.set(server, inventory);
  server.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) inventory.push({ method, url: route.url });
  });

  // Also cover authentication failures and unknown API routes.
  server.addHook('onSend', async (request, reply, payload) => {
    if (request.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    return payload;
  });
  server.setNotFoundHandler((_request, reply) => notFound(reply));
  server.setErrorHandler((error, request, reply) => {
    const status = (error as { statusCode?: number }).statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return reply.code(status).send({ error: 'bad_request' });
    }
    request.log.error({ err: error, route: request.routeOptions.url }, 'operator request failed');
    return reply.code(500).send({ error: 'internal_error' });
  });
  server.addHook('onResponse', async (request, reply) => {
    request.log.info(
      { method: request.method, route: request.routeOptions.url ?? null, statusCode: reply.statusCode },
      'request completed',
    );
  });

  const ui = opts.api === undefined ? undefined : opts.ui;
  const addressCheck = opts.api === undefined ? undefined : opts.addressCheck;
  const certificates = opts.api === undefined ? undefined : opts.certificateGate;
  const recordings = opts.api === undefined ? undefined : opts.recordings;
  const liveMedia = opts.api === undefined ? undefined : opts.liveMedia;
  const characterModels = opts.api === undefined ? undefined : opts.characterModels;
  const open = [
    ...OPEN_ROUTES,
    ...(ui?.openRoutes ?? []),
    ...(addressCheck?.openRoutes ?? []),
    ...(certificates?.openRoutes ?? []),
    ...(recordings?.openRoutes ?? []),
    ...(liveMedia?.openRoutes ?? []),
    ...(characterModels?.openRoutes ?? []),
  ];
  openLists.set(server, open);
  registerHealthRoute(server, opts.version);
  if (opts.api !== undefined) {
    const tokens: BearerResolvers = {
      readToken: opts.api.readToken,
      ...(opts.api.resolveBearer === undefined ? {} : { resolveBearer: opts.api.resolveBearer }),
      ...(ui === undefined ? {} : { resolveUiToken: ui.resolveUiToken }),
    };
    if (opts.control) server.register(opts.control);
    else registerStatusRoute(server, opts.api);
    const authPlugin = Object.assign(
      async (app: FastifyInstance) => {
        registerBearerAuth(app, { ...tokens, open: open.map((route) => route.url) });
      },
      { [Symbol.for('skip-override')]: true },
    );
    server.register(authPlugin);
    if (opts.events !== undefined) {
      registerEventsStreamRoute(server, {
        streams: opts.events.streams,
        authorize: opts.events.authorize ?? bearerAuthorizer(tokens, opts.api.listReceptionists),
        ...(opts.api.listReceptionists === undefined ? {} : { receptionists: opts.api.listReceptionists }),
        ...(opts.events.recheckMs === undefined ? {} : { recheckMs: opts.events.recheckMs }),
      });
    }
  }
  ui?.register(server);
  addressCheck?.register(server);
  certificates?.register(server);
  recordings?.register(server);
  liveMedia?.register(server);
  characterModels?.register(server);
  return server;
}
