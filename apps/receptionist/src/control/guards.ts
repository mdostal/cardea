// Request guards of the operator listener (ui-auth-session, UI.33). The operator UI is served by the
// listener itself, so its requests are same-origin: a request whose `Origin` equals the listener's own
// validated origin is accepted, and every other origin is refused.
//
// The Host header is validated first, so a page on another name that resolves to this machine (DNS
// rebinding) cannot pass as the listener's own origin. Accepted names: the loopback names, the
// address the listener is bound to, the local address the request arrived on (for a listener bound
// to every address, so a phone on the network can reach it by IP), and the names listed in
// `CARDEA_UI_HOSTS` (a comma-separated list, for an https address or private tunnel in front of the
// operator listener), and the host of the stored operator address (D92), which `CARDEA_UI_HOSTS` adds to.
import { isIP } from 'node:net';
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { callerOf, onAuthFailed } from '../http/auth.js';
import type { AnyOperation, OperationRegistry, OperationScope, OperationVia } from '../operations/types.js';
import { apiError } from './api/errors.js';
import { EXCLUSIONS } from './exclusions.js';

const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const WILDCARDS = new Set(['0.0.0.0', '::']);

/** `name` or `name:port`, with an IPv6 address in brackets. */
const HOST_HEADER = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?$/;

export const DEFAULT_API_RATE_LIMIT = 120;
export const DEFAULT_FAILED_AUTH_LIMIT = 20;
/**
 * A signed-in browser gets this many times the limit of a token: one screen reads about ten operations, so a
 * person going through the app quickly would otherwise be told to wait (PANT-3424).
 */
export const BROWSER_RATE_FACTOR = 8;

export interface OriginPolicy {
  /** The address the listener is bound to. */
  bindHost: string;
  /** Extra host names the operator allowed (`CARDEA_ALLOWED_HOSTS` / `CARDEA_UI_HOSTS`). */
  allowedHosts?: readonly string[];
  /** Host names allowed for this request beyond those: the stored operator address and a check in progress (D92). */
  extraHosts?: (request: FastifyRequest) => readonly string[];
}

function parseCsv(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h !== '');
}

/** The host names `CARDEA_ALLOWED_HOSTS` and `CARDEA_UI_HOSTS` list, lower-cased; blanks dropped. */
export function allowedHostsFrom(env: Record<string, string | undefined>): string[] {
  return [...new Set([...parseCsv(env.CARDEA_ALLOWED_HOSTS), ...parseCsv(env.CARDEA_UI_HOSTS)])];
}

/** The origins `CARDEA_ALLOWED_ORIGINS` lists, lower-cased; empty by default. */
export function allowedOriginsFrom(env: Record<string, string | undefined>): string[] {
  return parseCsv(env.CARDEA_ALLOWED_ORIGINS);
}

/** Requests per minute per token from `CARDEA_API_RATE_LIMIT`, defaulting to 120. */
export function apiRateLimitFrom(env: Record<string, string | undefined>): number {
  const raw = env.CARDEA_API_RATE_LIMIT;
  if (raw === undefined || raw.trim() === '') return DEFAULT_API_RATE_LIMIT;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_API_RATE_LIMIT;
}

function bracketed(address: string): string {
  return isIP(address) === 6 ? `[${address}]` : address;
}

/** The request's Host header when its name is one the listener answers to; otherwise undefined. */
export function validatedHost(request: FastifyRequest, policy: OriginPolicy): string | undefined {
  const header = request.headers.host;
  if (typeof header !== 'string') return undefined;
  const match = HOST_HEADER.exec(header);
  const name = match?.[1]?.toLowerCase();
  if (name === undefined) return undefined;
  const names = new Set(LOOPBACK_NAMES);
  if (!WILDCARDS.has(policy.bindHost)) names.add(bracketed(policy.bindHost).toLowerCase());
  const local = request.socket?.localAddress;
  if (WILDCARDS.has(policy.bindHost) && typeof local === 'string' && local !== '') {
    names.add(bracketed(local.replace(/^::ffff:/, '')).toLowerCase());
  }
  for (const h of policy.allowedHosts ?? []) names.add(h.toLowerCase());
  for (const h of policy.extraHosts?.(request) ?? []) names.add(h.toLowerCase());
  return names.has(name) ? header.toLowerCase() : undefined;
}

/**
 * True when the request comes from a page of this listener: the Host is valid, the `Origin` header is
 * `http://<host>` or `https://<host>` for that same Host, and a `Sec-Fetch-Site` header, when the
 * browser sends one, says `same-origin`. A request with no Origin is refused: browsers send one on
 * every POST, and the route this guards is only for browsers.
 */
export function isSameOrigin(request: FastifyRequest, policy: OriginPolicy): boolean {
  const host = validatedHost(request, policy);
  if (host === undefined) return false;
  const origin = request.headers.origin;
  if (typeof origin !== 'string') return false;
  if (origin.toLowerCase() !== `http://${host}` && origin.toLowerCase() !== `https://${host}`) return false;
  const site = request.headers['sec-fetch-site'];
  return site === undefined || site === 'same-origin';
}

/** Route config of the one kind of page another site may send a person back to (Google's consent answer). */
export const RETURN_ROUTE = Object.freeze({ returnFromAnotherSite: true });

/**
 * True for a person's own browser following another site's redirect to a route marked `RETURN_ROUTE`: a
 * top-level GET page load, never a fetch, a frame or a form post. Such a route trusts nothing but the
 * single-use value it handed out, so the redirect itself proves nothing and may come from anywhere.
 */
function isReturnFromAnotherSite(request: FastifyRequest): boolean {
  const config = request.routeOptions.config as { returnFromAnotherSite?: boolean } | undefined;
  return (
    config?.returnFromAnotherSite === true &&
    request.method === 'GET' &&
    request.headers['sec-fetch-mode'] === 'navigate' &&
    request.headers['sec-fetch-dest'] === 'document'
  );
}

/** Route config of the one page Google Meet may show in its frame (D197); the page's own rules name who may. */
export const FRAMED_ROUTE = Object.freeze({ framedByGoogleMeet: true });

/** True for the load of that page in a frame: a GET page load, never a fetch or a form post. */
function isFramedPage(request: FastifyRequest): boolean {
  const config = request.routeOptions.config as { framedByGoogleMeet?: boolean } | undefined;
  return (
    config?.framedByGoogleMeet === true &&
    request.method === 'GET' &&
    request.headers['sec-fetch-mode'] === 'navigate' &&
    request.headers['sec-fetch-dest'] === 'iframe'
  );
}

/**
 * Pure scope filter (B6b.6): returns the operations in `registry` that are exposed on `surface`
 * (not excluded) and whose declared scopes are all held in `scopes`.
 */
export function operationsForScopes(
  registry: OperationRegistry,
  scopes: ReadonlySet<OperationScope> | readonly OperationScope[],
  surface: OperationVia,
): AnyOperation[] {
  const held = scopes instanceof Set ? scopes : new Set<OperationScope>(scopes);
  return registry.operations.filter((op) => {
    if (!op.surfaces[surface]) return false;
    if (EXCLUSIONS.some((e) => e.name === op.name && !e[surface])) return false;
    return op.scopes.every((s) => held.has(s));
  });
}

interface Bucket {
  tokens: number;
  lastRefill: number;
}

/** Small in-process token bucket (B6b.12), no external dependency. */
export class TokenBucketLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly refillPerMs: number;

  constructor(
    private readonly capacity: number,
    windowMs = 60_000,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.refillPerMs = capacity / windowMs;
  }

  /** Consumes one token for `key`. Returns `{ allowed: true }` or `{ allowed: false, retryAfterSec }`. */
  take(key: string): { allowed: true } | { allowed: false; retryAfterSec: number } {
    const current = this.now();
    let bucket = this.buckets.get(key);
    if (bucket === undefined) {
      bucket = { tokens: this.capacity, lastRefill: current };
      this.buckets.set(key, bucket);
    } else if (current > bucket.lastRefill) {
      const elapsed = current - bucket.lastRefill;
      bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsed * this.refillPerMs);
      bucket.lastRefill = current;
    }
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return { allowed: true };
    }
    const missing = 1 - bucket.tokens;
    const retryAfterSec = Math.max(1, Math.ceil(missing / this.refillPerMs / 1000));
    return { allowed: false, retryAfterSec };
  }
}

export interface GuardDeps {
  bindHost: string;
  env?: Record<string, string | undefined>;
  /** Override requests/min per token (default: `CARDEA_API_RATE_LIMIT` or 120). */
  rateLimit?: number;
  /** Override failed-auth attempts/min per IP (default: 20). */
  failedAuthLimit?: number;
  /** See `OriginPolicy.extraHosts`. */
  extraHosts?: (request: FastifyRequest) => readonly string[];
  now?: () => number;
}

function isJsonContentType(header: string | string[] | undefined): boolean {
  if (typeof header !== 'string') return false;
  const mediaType = header.split(';', 1)[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
}

/**
 * Registers the shared operator-listener guards on `app` (B6b.4, B6b.12, B6b.24):
 * - Host validation against DNS rebinding (runs before route logic)
 * - HTTP hardening (POST Content-Type: application/json, no CORS, Origin allowlist, Sec-Fetch-Site)
 * - In-process per-token rate limit and per-IP failed-auth rate limit
 */
export function registerGuards(app: FastifyInstance, deps: GuardDeps): void {
  const env = deps.env ?? process.env;
  const policy: OriginPolicy = {
    bindHost: deps.bindHost,
    allowedHosts: allowedHostsFrom(env),
    ...(deps.extraHosts === undefined ? {} : { extraHosts: deps.extraHosts }),
  };
  const allowedOrigins = new Set(allowedOriginsFrom(env));
  const tokenLimiter = new TokenBucketLimiter(deps.rateLimit ?? apiRateLimitFrom(env), 60_000, deps.now);
  const browserLimiter = new TokenBucketLimiter(
    (deps.rateLimit ?? apiRateLimitFrom(env)) * BROWSER_RATE_FACTOR,
    60_000,
    deps.now,
  );
  const failedAuthLimiter = new TokenBucketLimiter(deps.failedAuthLimit ?? DEFAULT_FAILED_AUTH_LIMIT, 60_000, deps.now);

  // 1. Host validation & HTTP hardening (before any route logic or auth).
  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    if (validatedHost(request, policy) === undefined) {
      request.log.warn({ method: request.method, route: request.routeOptions.url }, 'refused unknown host header');
      return apiError(reply, 'forbidden');
    }

    const secFetchSite = request.headers['sec-fetch-site'];
    if (
      typeof secFetchSite === 'string' &&
      secFetchSite.toLowerCase() === 'cross-site' &&
      !isReturnFromAnotherSite(request) &&
      !isFramedPage(request)
    ) {
      request.log.warn({ method: request.method, route: request.routeOptions.url }, 'refused cross-site request');
      return apiError(reply, 'forbidden');
    }

    const origin = request.headers.origin;
    if (typeof origin === 'string') {
      const normalized = origin.toLowerCase();
      if (!allowedOrigins.has(normalized) && !isSameOrigin(request, policy)) {
        request.log.warn({ method: request.method, route: request.routeOptions.url }, 'refused foreign origin');
        return apiError(reply, 'forbidden');
      }
    }

    if (!request.is404 && request.method === 'POST' && !isJsonContentType(request.headers['content-type'])) {
      return reply.code(415).send({ error: { code: 'invalid_input', message: 'invalid input' } });
    }
  });

  // 2. Per-token rate limit (after bearer auth has populated callerOf(request)) and failed-auth rate limit.
  app.addHook('preParsing', async (request: FastifyRequest, reply: FastifyReply) => {
    const caller = callerOf(request);
    if (caller === undefined) return;
    const key = caller.kind === 'operator' ? (caller.id ?? 'operator') : caller.id;
    const result = (caller.kind === 'ui' ? browserLimiter : tokenLimiter).take(key);
    if (!result.allowed) {
      request.log.warn(
        { method: request.method, route: request.routeOptions.url, tokenId: key },
        'rate limit exceeded',
      );
      reply.header('retry-after', String(result.retryAfterSec));
      return apiError(reply, 'rate_limited');
    }
  });

  // Failed-auth rate limit hook registered with the bearer auth module.
  onAuthFailed(app, (request, reply) => {
    const ip = request.ip || 'unknown';
    const result = failedAuthLimiter.take(ip);
    if (!result.allowed) {
      request.log.warn({ method: request.method, route: request.routeOptions.url }, 'failed auth rate limit exceeded');
      reply.header('retry-after', String(result.retryAfterSec));
      apiError(reply, 'rate_limited');
      return true;
    }
    return false;
  });

  // 3. Never emit any CORS header.
  app.addHook('onSend', async (_request, reply, payload) => {
    for (const name of Object.keys(reply.getHeaders())) {
      if (name.toLowerCase().startsWith('access-control-')) {
        reply.removeHeader(name);
      }
    }
    return payload;
  });
}

/**
 * Fastify plugin wrapper around `registerGuards` with `Symbol.for('skip-override') = true`
 * so its hooks apply to the operator root instance (including `/health` and later `/mcp`).
 */
export function createGuardsPlugin(deps: GuardDeps): FastifyPluginAsync {
  return Object.assign(
    async (app: FastifyInstance) => {
      registerGuards(app, deps);
    },
    { [Symbol.for('skip-override')]: true },
  );
}
