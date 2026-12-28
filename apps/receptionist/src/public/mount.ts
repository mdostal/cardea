// Mounts adapter routes on the public listener (S1.71 to S1.74). The composition root builds the
// mount and hands it to `createPublicServer`; this module sees no store, registry, resolver or
// adapter, only the functions and the route list it is given.
//
// Trust rules. Everything here is reached by strangers. A path selects a receptionist only through
// an opaque route id that is looked up, never through a slug or anything the caller claims. Every
// refusal (a malformed id, an unknown id, a slug, a suffix or method the adapter did not declare, an
// adapter that is unavailable or was swapped for another, a handler that throws) is the same fixed
// 404, so none of them can be told apart. The handler is looked up on every request and never kept,
// so a new adapter instance serves the next request. Request content is passed to the handler as
// data and is never logged.
import websocket from '@fastify/websocket';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {
  PublicHttpHandler,
  PublicRequest,
  PublicResponse,
  PublicSocket,
  PublicSocketHandler,
} from '../contracts/public-routes.js';
import { notFound, PUBLIC_LIMITS, PUBLIC_PING_BODY, PUBLIC_RATE_LIMITED_BODY } from '../http/public.js';
import { createRateLimiter } from './rate-limit.js';
import {
  findTemplate,
  HTTP_ROUTE_PREFIX,
  parseRouteSuffix,
  type RouteTemplateShape,
  WS_ROUTE_PREFIX,
} from './route-grammar.js';
import { parseRouteId } from './route-id.js';

/** The reachability check: a fixed body that names no receptionist. */
export const PING_PATH = '/_cardea/ping';

/** Requests one bound route (route id, method and suffix) may receive in one minute. */
export const DEFAULT_ROUTE_REQUESTS_PER_MINUTE = 300;

/** Text frames a socket may queue before its handler starts reading; past it the socket is closed. */
const MAX_QUEUED_MESSAGES = 64;

const WS_UNSUPPORTED_DATA = 1003;
const WS_POLICY_VIOLATION = 1008;
const WS_INTERNAL_ERROR = 1011;
const WS_OPEN = 1;

/** One adapter that declares routes, as the composition root reads it from the registry. */
export interface RoutedAdapter {
  adapterId: string;
  capability: string;
  routes: readonly RouteTemplateShape[];
}

/** Where a failure inside the mount is reported. It carries no request content. */
export interface MountFault {
  stage: 'binding' | 'resolve' | 'handler' | 'response' | 'socket';
  adapterId?: string;
  error: unknown;
}

export interface MountDeps {
  /** Every registered adapter that declares routes. */
  adapters: readonly RoutedAdapter[];
  /** The binding of a route id, or `undefined` (`RouteBindings.resolveBinding`). */
  resolveBinding(routeId: string): Promise<{ scopeId: string; adapterId: string } | undefined>;
  /** The route a request belongs to when its body says so: a phone company may ring one address for many numbers. */
  routeFor?(routeId: string, pathSuffix: string, body: Buffer | undefined): Promise<string | undefined>;
  /**
   * The scope's current instance of a capability; called on every request (`resolver.get`). The
   * bound adapter id comes third: a receptionist may run several adapters of one capability (its
   * connected text channels), and the running one of that id answers.
   */
  resolve(
    scopeId: string,
    capability: string,
    adapterId?: string,
  ): Promise<{ ok: true; adapterId: string; instance: unknown } | { ok: false; reason: string }>;
  /** Requests per bound route per minute; default 300. */
  requestsPerMinute?: number;
  now?(): number;
  onFault?(fault: MountFault): void;
}

/** The slice of a `ws` socket the mount uses. */
interface RawSocket {
  readonly readyState: number;
  on(event: 'message', cb: (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => void): void;
  on(event: 'close', cb: () => void): void;
  send(data: string | Buffer): void;
  close(code?: number): void;
  terminate(): void;
}

type Admitted<H> = { handler: H; adapterId: string; request: PublicRequest };

function frameBytes(data: Buffer | ArrayBuffer | Buffer[]): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.isBuffer(data) ? data : Buffer.from(data);
}

/**
 * The socket as a handler sees it: text frames, and binary ones only once the handler asked for
 * them; in order, and a throwing callback closes it.
 */
function publicSocket(raw: RawSocket, fault: (error: unknown) => void): PublicSocket {
  const queued: (string | Buffer)[] = [];
  const closeCallbacks: (() => void)[] = [];
  let deliver: ((text: string) => void) | undefined;
  let deliverBinary: ((data: Buffer) => void) | undefined;
  let closed = false;

  const guarded = (run: () => void): void => {
    try {
      run();
    } catch (error) {
      fault(error);
      raw.close(WS_INTERNAL_ERROR);
    }
  };

  // Delivers one frame, or keeps it while its kind has no callback yet. A binary frame with no
  // `onBinary` once text is being delivered closes the socket, as it always has.
  const take = (frame: string | Buffer): void => {
    if (typeof frame === 'string' && deliver !== undefined) {
      const cb = deliver;
      guarded(() => cb(frame));
    } else if (typeof frame !== 'string' && deliverBinary !== undefined) {
      const cb = deliverBinary;
      guarded(() => cb(frame));
    } else if (typeof frame !== 'string' && deliver !== undefined) {
      raw.close(WS_UNSUPPORTED_DATA);
    } else if (queued.length >= MAX_QUEUED_MESSAGES) {
      raw.close(WS_POLICY_VIOLATION);
    } else {
      queued.push(frame);
    }
  };
  // Hands the kept frames over in order, up to the first one whose kind still has no callback.
  const flush = (): void => {
    while (queued.length > 0) {
      const frame = queued[0] as string | Buffer;
      if (typeof frame === 'string' ? deliver === undefined : deliverBinary === undefined && deliver === undefined) {
        return;
      }
      queued.shift();
      take(frame);
    }
  };

  raw.on('message', (data, isBinary) => {
    const bytes = frameBytes(data);
    if (queued.length > 0) {
      if (queued.length >= MAX_QUEUED_MESSAGES) raw.close(WS_POLICY_VIOLATION);
      else queued.push(isBinary ? bytes : bytes.toString('utf8'));
      return;
    }
    take(isBinary ? bytes : bytes.toString('utf8'));
  });
  raw.on('close', () => {
    closed = true;
    for (const cb of closeCallbacks.splice(0)) guarded(cb);
  });

  return {
    onMessage(cb) {
      deliver = cb;
      flush();
    },
    onBinary(cb) {
      deliverBinary = cb;
      flush();
    },
    onClose(cb) {
      if (closed) guarded(cb);
      else closeCallbacks.push(cb);
    },
    send(text) {
      if (raw.readyState === WS_OPEN) raw.send(text);
    },
    sendBinary(data) {
      if (raw.readyState === WS_OPEN) raw.send(data);
    },
    close(code) {
      raw.close(code);
    },
    isOpen: () => raw.readyState === WS_OPEN,
  };
}

/**
 * Builds the `mount` function for `createPublicServer`. It adds exactly four routes:
 *
 * - `GET /_cardea/ping`: a fixed body, for reachability checks;
 * - `POST /hooks/<routeId>/<suffix>` and `GET /hooks/<routeId>/<suffix>` for `http` templates; a
 *   template with `rawBody` receives the exact bytes sent as `req.rawBody`, and no body is parsed;
 * - `GET /ws/<routeId>/<suffix>`, a WebSocket upgrade, for `ws` templates.
 *
 * On every request it parses the route id, resolves its binding, checks that the bound adapter
 * declared this kind, method and suffix, counts the request against the route's rate limit (429
 * when over), asks the resolver for the receptionist's current instance, checks that it is the
 * bound adapter, and calls `instance.routeHandlers[kind][suffix]`. An upgrade is decided before the
 * handshake: a refused one gets the fixed 404 and no socket.
 */
export function createMount(deps: MountDeps): (app: FastifyInstance) => void {
  const adapters = new Map(deps.adapters.map((adapter) => [adapter.adapterId, adapter]));
  const limiter = createRateLimiter({
    limit: deps.requestsPerMinute ?? DEFAULT_ROUTE_REQUESTS_PER_MINUTE,
    windowMs: 60_000,
    ...(deps.now ? { now: deps.now } : {}),
  });
  const fault = (stage: MountFault['stage'], error: unknown, adapterId?: string): void => {
    try {
      deps.onFault?.({ stage, error, ...(adapterId === undefined ? {} : { adapterId }) });
    } catch {
      // A failing reporter must not change what a stranger sees.
    }
  };

  /** The handler for this request, `'limited'`, or `undefined` for every kind of refusal. */
  async function admit<H>(kind: 'http' | 'ws', request: FastifyRequest): Promise<Admitted<H> | 'limited' | undefined> {
    const params = request.params as { routeId?: unknown; suffix?: unknown };
    const routeId = parseRouteId(params.routeId);
    const pathSuffix = parseRouteSuffix(params.suffix);
    const method = request.method;
    if (routeId === undefined || pathSuffix === undefined || (method !== 'GET' && method !== 'POST')) return undefined;

    let binding: { scopeId: string; adapterId: string } | undefined;
    try {
      binding = await deps.resolveBinding(routeId);
    } catch (error) {
      fault('binding', error);
      return undefined;
    }
    if (binding === undefined) return undefined;
    const adapter = adapters.get(binding.adapterId);
    if (adapter === undefined) return undefined;
    const template = findTemplate(adapter.routes, kind, method, pathSuffix);
    if (template === undefined) return undefined;
    if (!limiter.take(`${kind} ${method} ${routeId} ${pathSuffix}`)) return 'limited';

    // Another route of the same adapter only; the handler still sees the path as received, which some carriers sign.
    let servedRoute = routeId;
    if (kind === 'http' && deps.routeFor !== undefined && Buffer.isBuffer(request.body)) {
      try {
        const other = await deps.routeFor(routeId, pathSuffix, request.body);
        if (other !== undefined && other !== routeId) {
          const bound = await deps.resolveBinding(other);
          if (bound?.adapterId !== binding.adapterId) return undefined;
          binding = bound;
          servedRoute = other;
        }
      } catch (error) {
        fault('binding', error, adapter.adapterId);
        return undefined;
      }
    }

    let instance: unknown;
    try {
      const resolved = await deps.resolve(binding.scopeId, adapter.capability, binding.adapterId);
      // The receptionist may have moved to another adapter since the id was bound: that one never answers for it.
      if (!resolved.ok || resolved.adapterId !== binding.adapterId) return undefined;
      instance = resolved.instance;
    } catch (error) {
      fault('resolve', error, adapter.adapterId);
      return undefined;
    }
    const handlers = (instance as { routeHandlers?: Record<string, unknown> } | null)?.routeHandlers?.[kind];
    const handler =
      typeof handlers === 'object' && handlers !== null && Object.hasOwn(handlers, pathSuffix)
        ? (handlers as Record<string, unknown>)[pathSuffix]
        : undefined;
    if (typeof handler !== 'function') return undefined;

    const [path = '', ...rest] = request.url.split('?');
    const body = request.body;
    return {
      handler: handler as H,
      adapterId: adapter.adapterId,
      request: {
        method,
        routeId: servedRoute,
        pathSuffix,
        path,
        query: rest.join('?'),
        headers: request.headers,
        ...(template.rawBody === true ? { rawBody: Buffer.isBuffer(body) ? body : Buffer.alloc(0) } : {}),
      },
    };
  }

  const limited = (reply: FastifyReply): FastifyReply =>
    reply.code(429).type('application/json; charset=utf-8').send(PUBLIC_RATE_LIMITED_BODY);

  async function serveHttp(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
    const admitted = await admit<PublicHttpHandler>('http', request);
    if (admitted === 'limited') return limited(reply);
    if (admitted === undefined) return notFound(reply);

    let response: PublicResponse;
    try {
      response = await admitted.handler(admitted.request);
    } catch (error) {
      fault('handler', error, admitted.adapterId);
      return notFound(reply);
    }
    const status = response?.status;
    const body = response?.body;
    if (
      !Number.isInteger(status) ||
      status < 200 ||
      status > 599 ||
      (body !== undefined && typeof body !== 'string' && !(body instanceof Uint8Array))
    ) {
      fault('response', new Error('the handler returned no usable response'), admitted.adapterId);
      return notFound(reply);
    }
    reply.code(status);
    for (const [name, value] of Object.entries(response.headers ?? {})) reply.header(name, value);
    if (body === undefined) return reply.send();
    return reply.send(typeof body === 'string' ? body : Buffer.from(body.buffer, body.byteOffset, body.byteLength));
  }

  const isUpgrade = (request: FastifyRequest): boolean => (request as { ws?: boolean }).ws === true;
  // An upgrade is answered only by a `ws` template. On any other route it is refused here, before
  // the handshake; left alone, the WebSocket plugin would complete the upgrade and then drop it.
  const refuseUpgrade = async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> =>
    isUpgrade(request) ? notFound(reply) : undefined;

  // The handler chosen before the handshake, picked up once the socket exists.
  const admittedSockets = new WeakMap<object, Admitted<PublicSocketHandler>>();

  return (app) => {
    // Bodies reach handlers as the exact bytes sent; the core parses none of them.
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));

    void app.register(websocket, {
      options: { maxPayload: PUBLIC_LIMITS.bodyBytes },
      errorHandler: (error, socket) => {
        fault('socket', error);
        socket.terminate();
      },
    });

    void app.register(async (routes) => {
      routes.get(PING_PATH, { onRequest: refuseUpgrade }, (_request, reply) =>
        reply
          .code(200)
          .header('cache-control', 'no-store')
          .type('application/json; charset=utf-8')
          .send(PUBLIC_PING_BODY),
      );

      routes.route({
        method: ['GET', 'POST'],
        url: `${HTTP_ROUTE_PREFIX}/:routeId/:suffix`,
        onRequest: refuseUpgrade,
        handler: serveHttp,
      });

      routes.route({
        method: 'GET',
        url: `${WS_ROUTE_PREFIX}/:routeId/:suffix`,
        // Runs before the handshake: a refusal here is an ordinary HTTP answer and no socket opens.
        preValidation: async (request, reply) => {
          if (!isUpgrade(request)) return notFound(reply);
          const admitted = await admit<PublicSocketHandler>('ws', request);
          if (admitted === 'limited') return limited(reply);
          if (admitted === undefined) return notFound(reply);
          admittedSockets.set(request.raw, admitted);
          return undefined;
        },
        handler: (_request, reply) => notFound(reply),
        wsHandler: (socket, request) => {
          const raw = socket as unknown as RawSocket;
          const admitted = admittedSockets.get(request.raw);
          if (admitted === undefined) {
            raw.terminate();
            return;
          }
          admittedSockets.delete(request.raw);
          const report = (error: unknown) => fault('handler', error, admitted.adapterId);
          const open = publicSocket(raw, report);
          try {
            admitted.handler(open, admitted.request);
          } catch (error) {
            report(error);
            raw.close(WS_INTERNAL_ERROR);
          }
        },
      });
    });
  };
}
