// Bearer authentication for the operator listener (R0.7). The token is read from the
// `Authorization` header only, compared in constant time, and never reaches a log line.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { apiError } from '../control/api/errors.js';
import type { TokenRecord } from '../home/token.js';
import { OPERATION_SCOPES, type OperationScope } from '../operations/scopes.js';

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
  | { kind: 'operator'; id?: string }
  | { kind: 'token'; id: string; scopes: readonly OperationScope[]; receptionists: 'all' | readonly string[] }
  | {
      kind: 'ui';
      id: string;
      scopes: readonly string[];
      receptionists: readonly string[];
      /** The shared page for several companies opened this session (PANT-4908): its browser may be anywhere. */
      throughDoor?: boolean;
    };

const callers = new WeakMap<FastifyRequest, BearerCaller>();

type AuthFailureHandler = (request: FastifyRequest, reply: FastifyReply) => boolean;
const authFailureHandlers = new WeakMap<FastifyInstance, AuthFailureHandler[]>();

/** Registers a hook invoked on failed bearer auth; returning true means the hook already sent the reply (e.g. 429). */
export function onAuthFailed(app: FastifyInstance, handler: AuthFailureHandler): void {
  const list = authFailureHandlers.get(app) ?? [];
  list.push(handler);
  authFailureHandlers.set(app, list);
}

/** The caller of a request that passed the bearer check; undefined on an open route. */
export function callerOf(request: FastifyRequest): BearerCaller | undefined {
  return callers.get(request);
}

export interface BearerResolvers {
  /** The current operator token; called on every request, so a rotated token takes effect at once. */
  readToken(): Promise<string>;
  /** Optional token-record resolver (`tokens.json` + `secrets.env`). */
  resolveBearer?(presented: string): Promise<TokenRecord | undefined>;
  /**
   * Looks a presented token up among the `ui` token records; called on every request after the
   * operator token did not match, so a revoked or expired record is refused at once.
   */
  resolveUiToken?(presented: string): Promise<Omit<Extract<BearerCaller, { kind: 'ui' }>, 'kind'> | undefined>;
}

export interface BearerAuthOptions extends BearerResolvers {
  /** Route paths that need no token. Every other route, present or future, needs one. */
  open: readonly string[];
}

function isFullOperatorRecord(record: TokenRecord): boolean {
  return record.receptionists === 'all' && OPERATION_SCOPES.every((scope) => record.scopes.includes(scope));
}

/**
 * The caller a presented token belongs to now: the operator token or a token record, then a `ui`
 * session. Nothing is kept between calls, so a rotated, revoked or expired token stops matching at once.
 */
export async function resolveCaller(
  opts: BearerResolvers,
  presented: string,
): Promise<{ caller: BearerCaller } | { tokenReadable: boolean }> {
  let tokenReadable = true;
  if (opts.resolveBearer !== undefined) {
    const record = await opts.resolveBearer(presented).catch(() => undefined);
    if (record !== undefined) {
      return {
        caller: isFullOperatorRecord(record) ? { kind: 'operator', id: record.id } : { kind: 'token', ...record },
      };
    }
  } else {
    let expected: string | undefined;
    try {
      expected = await opts.readToken();
    } catch {
      // The cause may quote the secrets file; say only that it could not be read.
      expected = undefined;
    }
    if (expected === undefined || expected === '') tokenReadable = false;
    else if (tokensMatch(presented, expected)) return { caller: { kind: 'operator' } };
  }
  const ui = await opts.resolveUiToken?.(presented).catch(() => undefined);
  return ui === undefined ? { tokenReadable } : { caller: { kind: 'ui', ...ui } };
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
    const found = presented === undefined ? undefined : await resolveCaller(opts, presented);
    if (found !== undefined && 'caller' in found) {
      callers.set(request, found.caller);
      return;
    }
    const reason =
      found === undefined
        ? 'no bearer token in the Authorization header'
        : found.tokenReadable
          ? 'wrong token'
          : 'the operator token could not be read';

    for (const handler of authFailureHandlers.get(app) ?? []) {
      if (handler(request, reply)) return;
    }

    request.log.warn({ method: request.method, route, reason }, 'operator authentication failed');
    if (route.startsWith('/api/v1/operations/') || route === '/api/v1/openapi.json' || route.startsWith('/mcp')) {
      reply.header('www-authenticate', 'Bearer');
      return apiError(reply, 'unauthorized');
    }
    return reply.code(401).header('www-authenticate', 'Bearer').send(UNAUTHORIZED);
  });
}
