// The public listener (R0.7): its own Fastify instance, with no route of its own. This file must
// import no store, registry, capability or adapter module (test/boundary/public-imports.test.ts);
// whatever a later epic serves here arrives through the injected `mount` hook.
import Fastify, { type FastifyInstance, type FastifyReply, LogController } from 'fastify';

/** The one body the public listener answers with; it names nothing internal. */
export const PUBLIC_NOT_FOUND_BODY = '{"error":"not_found"}';

export interface PublicServerOptions {
  /** Adds routes to the public instance. Only the composition root passes one. */
  mount?(app: FastifyInstance): void;
}

function notFound(reply: FastifyReply): FastifyReply {
  return reply.code(404).type('application/json; charset=utf-8').send(PUBLIC_NOT_FOUND_BODY);
}

/**
 * Builds the public listener; the caller listens. Trust rule: the instance has zero routes of its
 * own, so no operator route and no bearer token means anything here; every path and method, and
 * every request Fastify itself would refuse (a bad body, a bad URL), gets the same fixed 404 with no
 * `server` or version header, so nothing internal can reach a guest. It keeps no request log.
 */
export function createPublicServer(opts: PublicServerOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: false,
    logController: new LogController({ disableRequestLogging: true }),
    exposeHeadRoutes: false,
    frameworkErrors: (_error, _request, reply) => notFound(reply),
  });
  app.setNotFoundHandler((_request, reply) => notFound(reply));
  app.setErrorHandler((_error, _request, reply) => notFound(reply));
  opts.mount?.(app);
  return app;
}
