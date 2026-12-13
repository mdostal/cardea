import Fastify, { type FastifyBaseLogger, type FastifyInstance, type FastifyReply, LogController } from 'fastify';
import type { Logger } from 'pino';
import {
  type EventStreams,
  operatorTokenAuthorizer,
  registerEventsStreamRoute,
  type StreamAuthorize,
} from '../control/events-stream/index.js';
import { registerBearerAuth } from './auth.js';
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
  api?: StatusRouteDeps & { readToken(): Promise<string> };
  /**
   * The conversation event stream (`GET /api/v1/events/stream`), mounted only together with `api`.
   * `authorize` defaults to the operator token, which holds every scope and every receptionist.
   */
  events?: { streams: EventStreams; authorize?: StreamAuthorize };
}

/** The route path that needs no token. */
const OPEN_ROUTES = ['/health'] as const;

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
 * serves operator routes only, GET only, and anything else, `/public/*` and `/webhooks/*` included,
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
    frameworkErrors: (_error, _request, reply) => notFound(reply),
  });

  const inventory: RouteEntry[] = [];
  inventories.set(server, inventory);
  server.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) inventory.push({ method, url: route.url });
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

  if (opts.api !== undefined) registerBearerAuth(server, { readToken: opts.api.readToken, open: OPEN_ROUTES });
  registerHealthRoute(server, opts.version);
  if (opts.api !== undefined) registerStatusRoute(server, opts.api);
  if (opts.api !== undefined && opts.events !== undefined) {
    registerEventsStreamRoute(server, {
      streams: opts.events.streams,
      authorize: opts.events.authorize ?? operatorTokenAuthorizer(opts.api.readToken),
    });
  }
  return server;
}
