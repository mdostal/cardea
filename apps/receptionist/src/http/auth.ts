// Bearer authentication for the operator listener (R0.7). The token is read from the
// `Authorization` header only, compared in constant time, and never reaches a log line.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { apiError } from '../control/api/errors.js';

const UNAUTHORIZED = { error: 'unauthorized' } as const;

/** `Authorization: Bearer <token>`: this scheme, spelled this way, with one space and a non-empty token. */
const BEARER = /^Bearer ([\x21-\x7e]+)$/;

/**
 * True when the presented token is the expected one. Trust rule: both sides are hashed with SHA-256
 * and the digests compared with `timingSafeEqual`, so the time taken says nothing about the token
 * or its length, and unequal lengths never throw.
 */
export function tokensMatch(presented: string, expected: string): boolean {
  const a = createHash('sha256').update(presented, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/**
 * The token in an `Authorization` header, or undefined. Trust rule: only the `Bearer` scheme counts;
 * Basic, a bare token and a repeated header are all refused.
 */
export function bearerToken(header: string | string[] | undefined): string | undefined {
  if (typeof header !== 'string') return undefined;
  return header.match(BEARER)?.[1];
}

/**
 * Who a request that passed the bearer check came from: the operator token, which holds every scope,
 * or a browser's `ui` token (ui-auth-session), which holds only its record's scopes and receptionists.
 */
export type BearerCaller =
  { kind: 'operator' } | { kind: 'ui'; id: string; scopes: readonly string[]; receptionists: readonly string[] };

const callers = new WeakMap<FastifyRequest, BearerCaller>();

/** The caller of a request that passed the bearer check; undefined on an open route. */
export function callerOf(request: FastifyRequest): BearerCaller | undefined {
  return callers.get(request);
}

export interface BearerAuthOptions {
  /** The current operator token; called on every request, so a rotated token takes effect at once. */
  readToken(): Promise<string>;
  /**
   * Looks a presented token up among the `ui` token records; called on every request after the
   * operator token did not match, so a revoked or expired record is refused at once.
   */
  resolveUiToken?(presented: string): Promise<Omit<Extract<BearerCaller, { kind: 'ui' }>, 'kind'> | undefined>;
  /** Route paths that need no token. Every other route, present or future, needs one. */
  open: readonly string[];
}

/**
 * Puts the bearer check in front of every route of `app` except those in `open`. Trust rule: a route
 * is closed unless it is named open; the token is taken from the header only, so one in a query
 * string or a cookie is a 401; a failure is logged with the method and the route path and nothing
 * the caller sent. A request that matches no route is left to the 404 handler.
 */
export function registerBearerAuth(app: FastifyInstance, opts: BearerAuthOptions): void {
  const open = new Set(opts.open);
  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    const route = request.routeOptions.url;
    if (request.is404 || route === undefined || open.has(route)) return;

    const presented = bearerToken(request.headers.authorization);
    let reason: string;
    if (presented === undefined) {
      reason = 'no bearer token in the Authorization header';
    } else {
      let expected: string | undefined;
      try {
        expected = await opts.readToken();
      } catch {
        // The cause may quote the secrets file; say only that it could not be read.
        expected = undefined;
      }
      if (expected !== undefined && expected !== '' && tokensMatch(presented, expected)) {
        callers.set(request, { kind: 'operator' });
        return;
      }
      const ui =
        opts.resolveUiToken === undefined ? undefined : await opts.resolveUiToken(presented).catch(() => undefined);
      if (ui !== undefined) {
        callers.set(request, { kind: 'ui', ...ui });
        return;
      }
      reason = expected === undefined || expected === '' ? 'the operator token could not be read' : 'wrong token';
    }

    request.log.warn({ method: request.method, route, reason }, 'operator authentication failed');
    if (route.startsWith('/api/v1/operations/') || route === '/api/v1/openapi.json') {
      reply.header('www-authenticate', 'Bearer');
      return apiError(reply, 'unauthorized');
    }
    return reply.code(401).header('www-authenticate', 'Bearer').send(UNAUTHORIZED);
  });
}
