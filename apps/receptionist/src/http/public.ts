// The public listener (R0.7): its own Fastify instance, with no route of its own. This file must
// import no store, registry, capability or adapter module (test/boundary/public-imports.test.ts);
// whatever a later epic serves here arrives through the injected `mount` hook.
import Fastify, { type FastifyInstance, type FastifyReply, LogController } from 'fastify';

/** The one body the public listener answers with; it names nothing internal. */
export const PUBLIC_NOT_FOUND_BODY = '{"error":"not_found"}';

/** The fixed body of `GET /_cardea/ping`, the one generic route the core mounts (reachability only). */
export const PUBLIC_PING_BODY = '{"ok":true}';

/** The body of a refusal for too many requests on one bound route. */
export const PUBLIC_RATE_LIMITED_BODY = '{"error":"rate_limited"}';

/**
 * The outermost hard limits on what a stranger can send (D38, layer two). A body over the limit is
 * refused before any handler runs; a connection that is slow to send its headers or its request, or
 * that sits idle, is closed.
 */
export const PUBLIC_LIMITS = Object.freeze({
  bodyBytes: 64 * 1024,
  headersTimeoutMs: 10_000,
  requestTimeoutMs: 15_000,
  connectionTimeoutMs: 60_000,
  keepAliveTimeoutMs: 5_000,
});

export interface PublicServerOptions {
  /** Adds routes to the public instance. Only the composition root passes one. */
  mount?(app: FastifyInstance): void;
}

/** Answers with the one fixed 404. The mount uses it for every refusal, so all of them look the same. */
export function notFound(reply: FastifyReply): FastifyReply {
  return reply.code(404).type('application/json; charset=utf-8').send(PUBLIC_NOT_FOUND_BODY);
}

/**
 * Builds the public listener; the caller listens. Trust rule: the instance has zero routes of its
 * own, so no operator route and no bearer token means anything here; every path and method, and
 * every request Fastify itself would refuse (a bad body, a body over 64 kB, a bad URL), gets the
 * same fixed 404 with no `server` or version header, so nothing internal can reach a guest. It keeps
 * no request log. The only routes it ever has are the ones `mount` adds (src/public/mount.ts).
 */
export function createPublicServer(opts: PublicServerOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: false,
    logController: new LogController({ disableRequestLogging: true }),
    exposeHeadRoutes: false,
    bodyLimit: PUBLIC_LIMITS.bodyBytes,
    requestTimeout: PUBLIC_LIMITS.requestTimeoutMs,
    connectionTimeout: PUBLIC_LIMITS.connectionTimeoutMs,
    keepAliveTimeout: PUBLIC_LIMITS.keepAliveTimeoutMs,
    frameworkErrors: (_error, _request, reply) => notFound(reply),
  });
  app.setNotFoundHandler((_request, reply) => notFound(reply));
  app.setErrorHandler((_error, _request, reply) => notFound(reply));
  app.server.headersTimeout = PUBLIC_LIMITS.headersTimeoutMs;
  opts.mount?.(app);
  return app;
}
