// `GET /api/v1/events/stream?slug=<slug>[&session=<id>]` (ui-sse-stream): the streaming form of
// `calls.events`, on the operator listener only. This is the only file of the stream that touches
// the HTTP response. It is written on the raw Node response (about forty lines) rather than with
// `@fastify/sse`: that package is pre-1.0 (0.6.x) and owns its own encoding and buffering, while
// this route needs the pure encoder in `frames.ts` and the byte-level backpressure check in
// `stream.ts`. Trust rules:
// - The bearer comes from the `Authorization` header only (the shared hook and `authorize` both
//   read it there); a token in the query string or a cookie is never looked at, so it is a 401.
// - The caller needs `read_sensitive`, the scope of `calls.events`, and a token limited to named
//   receptionists may stream only those; both are checked before a byte of the stream is sent, and
//   again every few seconds, so a stream ends soon after its token is revoked or expires.
// - The response carries no CORS header, is never cached and asks proxies not to buffer it.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { EVENT_ID_PATTERN } from '../../events/types.js';
import { type BearerResolvers, bearerToken, resolveCaller } from '../../http/auth.js';
import { OPERATION_SCOPES, type OperationScope } from '../../operations/scopes.js';
import { parseSlug } from '../../store/slug.js';
import { parseLastEventId } from './frames.js';
import type { EventStreams, StreamSink } from './stream.js';

/** The route path, declared as the streaming form of `calls.events`. */
export const EVENTS_STREAM_ROUTE = '/api/v1/events/stream';

/** What `authorize` found out about the caller's token. */
export interface StreamPrincipal {
  /** A stable id of the token record (never the token itself); the per-token stream cap counts it. */
  tokenId: string;
  scopes: readonly OperationScope[];
  receptionists: 'all' | readonly string[];
  browserOperator?: boolean;
}

/** Resolves the bearer of a request to its token record; `undefined` is a 401. */
export type StreamAuthorize = (request: FastifyRequest) => Promise<StreamPrincipal | undefined>;

export interface EventsStreamRouteDeps {
  streams: EventStreams;
  authorize: StreamAuthorize;
  /** `STREAM_RECHECK_MS` unless a test shortens it. */
  recheckMs?: number;
}

/**
 * The authoriser of the operator listener: the same tokens, looked up the same way, as the bearer
 * check in front of every route. The operator token holds every scope and receptionist; a token
 * record and a browser session hold what their record says. Nothing is kept between calls.
 */
export function bearerAuthorizer(tokens: BearerResolvers, list?: () => Promise<{ slug: string }[]>): StreamAuthorize {
  return async (request) => {
    const presented = bearerToken(request.headers.authorization);
    if (presented === undefined) return undefined;
    const found = await resolveCaller(tokens, presented);
    if (!('caller' in found)) return undefined;
    const { caller } = found;
    const reach = caller.kind === 'ui' ? caller.receptionists : undefined;
    const all = reach && list ? await list() : [];
    const browserOperator = reach !== undefined && all.length > 0 && all.every(({ slug }) => reach.includes(slug));
    return caller.kind === 'operator'
      ? { tokenId: caller.id ?? 'operator', scopes: OPERATION_SCOPES, receptionists: 'all' }
      : {
          tokenId: caller.id,
          scopes: OPERATION_SCOPES.filter((scope) => (caller.scopes as readonly string[]).includes(scope)),
          receptionists: caller.receptionists,
          browserOperator,
        };
  };
}

/** How often the token of an open stream is looked up again; a revoked browser stops seeing the call within it. */
export const STREAM_RECHECK_MS = 5_000;

// Install reach grants the private feed only. The slug check still uses the actual pairing.
const restricted = (principal: StreamPrincipal) => principal.receptionists !== 'all' && !principal.browserOperator;
const mayStream = (principal: StreamPrincipal, slug: string): boolean =>
  principal.scopes.includes('read_sensitive') &&
  (principal.receptionists === 'all' || principal.receptionists.includes(slug));

const STREAM_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-store',
  'x-accel-buffering': 'no',
  connection: 'keep-alive',
} as const;

const fail = (reply: FastifyReply, status: number, code: string, message: string) =>
  reply.code(status).send({ error: { code, message } });

const single = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** Registers the stream route on `app` (the operator listener) and closes every stream before it closes. */
export function registerEventsStreamRoute(app: FastifyInstance, deps: EventsStreamRouteDeps): void {
  app.addHook('preClose', async () => deps.streams.dispose());
  app.get(EVENTS_STREAM_ROUTE, { config: { operation: 'calls.events', streaming: true } }, async (request, reply) => {
    const principal = await deps.authorize(request);
    if (principal === undefined) {
      return reply.code(401).header('www-authenticate', 'Bearer').send({ error: 'unauthorized' });
    }
    if (!principal.scopes.includes('read_sensitive')) {
      return fail(reply, 403, 'forbidden', 'The event stream needs the read_sensitive scope.');
    }
    const query = (request.query ?? {}) as Record<string, unknown>;
    const slug = parseSlug(single(query.slug) ?? '');
    const session = single(query.session);
    const afterSeq = parseLastEventId(request.headers['last-event-id']);
    if (!slug.ok || (query.session !== undefined && (session === undefined || !EVENT_ID_PATTERN.test(session)))) {
      return fail(reply, 400, 'invalid_input', 'Pass slug=<receptionist> and optionally session=<session id>.');
    }
    if (afterSeq === null) return fail(reply, 400, 'invalid_input', 'Last-Event-ID must be a sequence number.');
    if (principal.receptionists !== 'all' && !principal.receptionists.includes(slug.slug)) {
      return fail(reply, 403, 'forbidden', 'This token is not allowed to read that receptionist.');
    }

    const raw = reply.raw;
    const sink: StreamSink = {
      write: (chunk) => {
        if (!raw.writableEnded && !raw.destroyed) raw.write(chunk);
      },
      pendingBytes: () => raw.writableLength,
      close: () => {
        if (!raw.writableEnded) raw.end();
        // A consumer that reads nothing never drains the end either; drop its socket.
        if (raw.writableLength > 0) setTimeout(() => raw.destroy(), 1_000).unref();
      },
    };
    const opened = deps.streams.open(
      {
        tokenId: principal.tokenId,
        restricted: restricted(principal),
        scopeId: slug.slug,
        ...(session === undefined ? {} : { sessionId: session }),
        ...(afterSeq === undefined ? {} : { afterSeq }),
      },
      sink,
    );
    if (!opened.ok) return fail(reply, opened.status, 'rate_limited', opened.message);

    reply.hijack();
    raw.writeHead(200, STREAM_HEADERS);
    raw.flushHeaders();
    // A stream outlives the request that opened it, so the token is checked again while it is open.
    const recheck = setInterval(async () => {
      const current = await deps.authorize(request).catch(() => undefined);
      if (current === undefined || !mayStream(current, slug.slug) || (!restricted(principal) && restricted(current)))
        opened.stream.close();
    }, deps.recheckMs ?? STREAM_RECHECK_MS);
    recheck.unref();
    raw.on('close', () => {
      clearInterval(recheck);
      opened.stream.close();
    });
  });
}
