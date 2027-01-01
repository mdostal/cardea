// The shared page of several companies (PANT-4909, D250 to D256): one address outside every install, which serves the
// page itself, signs a device in once and passes each company's calls on. In the code and the documents it is called
// the door. Trust rules:
// - it listens on loopback only; other devices come through the private address, never through Funnel;
// - the name in Host is one of its own, a request another site sent is refused everywhere, and a change must come
//   from a page of this address (the table in section 4 of the epic's design);
// - the token of the door comes in the Authorization header only, there is no cookie, and it always takes a code (D254);
// - only the path names the company (D253): no header, body or stored choice does;
// - it keeps and logs nothing a company says: method, the company's tag, the name of the route and the status.
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  LogController,
} from 'fastify';
import { z } from 'zod';
import { isSameOrigin, type OriginPolicy, validatedHost } from '../control/guards.js';
import { ATTEMPT_WINDOW_MS, createAttemptLimiter, redeemPairing } from '../control/ui/pairing.js';
import { registerUiShell } from '../control/ui/static.js';
import { version } from '../core/version.js';
import { UI_DEVICE_LABEL } from '../home/ui-constants.js';
import { bearerToken } from '../http/auth.js';
import type { Logger } from '../log/logger.js';
import { type Companies, CompanyRefused, createCompanies } from './companies.js';
import { forward } from './forward.js';
import { companyPath, type Decision, decide, oddPath } from './routes.js';
import { createSockets } from './sockets.js';
import { type Company, type Device, type DoorStore, endOf } from './store.js';

/** Streams and sockets one device may have open. */
export const MOST_OPEN = 32;
/** Non-stream requests one device may have in flight at once. */
export const MOST_IN_FLIGHT = 32;
/** How often the service looks whether a command took a device or a company away, and tells companies that were down. */
const WATCH_MS = 1000;
const SETTLE_MS = 30_000;
/** Codes tried in a minute, right or wrong, before the rest of it is refused. */
const MOST_CODES = 30;

const ERRORS = {
  door_signed_out: [401, 'This device is not signed in.'],
  company_down: [503, 'This company does not answer right now.'],
  company_unknown: [404, 'There is no such company here.'],
  company_removed_device: [403, "This device was removed on this company's own page."],
  too_large: [413, 'The company did not take all of this. It may be too large.'],
  request_timeout: [408, 'The request body took too long to arrive.'],
  not_through_door: [403, "Open this company's own page for this."],
  forbidden: [403, 'forbidden'],
  not_found: [404, 'not found'],
  invalid_input: [400, 'invalid input'],
  unauthorized: [401, 'That code does not work. Make a new one on the computer Cardea runs on.'],
  rate_limited: [429, 'Too many tries. Wait a minute and try again.'],
} as const;
type DoorError = keyof typeof ERRORS;

function refuse(reply: FastifyReply, code: DoorError, message?: string): FastifyReply {
  const [status, text] = ERRORS[code];
  if (code === 'request_timeout' || code === 'too_large') reply.header('connection', 'close');
  return reply
    .code(status)
    .header('cache-control', 'no-store')
    .send({ error: { code, message: message ?? text } });
}

const label = z.string().regex(UI_DEVICE_LABEL);
const signInBody = z.strictObject({
  code: z.string().min(1).max(32),
  device: label.optional(),
  remember: z.boolean().optional(),
  installed: z.boolean().optional(),
});
const renameBody = z.strictObject({ id: z.string().max(32), label });
const removeBody = z.strictObject({ id: z.string().max(32) });

export interface DoorOptions {
  store: DoorStore;
  logger: Logger;
  /** Test seams. */
  dist?: string;
  clock?: () => number;
  companies?: Companies;
  helloMs?: number;
  watchMs?: number;
  bodyTimeoutMs?: number;
  mostUnknownPerIp?: number;
}

/** What Tailscale writes into a request that came from the internet (Funnel). */
const FROM_THE_INTERNET = 'tailscale-funnel-request';

export function createDoorServer(opts: DoorOptions): FastifyInstance {
  const { store } = opts;
  const clock = opts.clock ?? Date.now;
  const relClock = opts.clock ?? (() => performance.now());
  const loggerInstance: FastifyBaseLogger = opts.logger;
  const app = Fastify({
    loggerInstance,
    logController: new LogController({ disableRequestLogging: true }),
    exposeHeadRoutes: false,
    // Otherwise one kept connection of a page holds up a restart for more than a minute.
    forceCloseConnections: true,
    frameworkErrors: (_error, _request, reply) => void refuse(reply as FastifyReply, 'not_found'),
  });
  const policy: OriginPolicy = {
    bindHost: '127.0.0.1',
    extraHosts: () => {
      const url = store.address()?.url;
      return url === undefined ? [] : [new URL(url).hostname];
    },
  };

  /** What every request must pass, sockets too: the first two columns of the table. Undefined when it may go on. */
  function checked(request: Pick<FastifyRequest, 'headers' | 'socket'>, change: boolean): 'forbidden' | undefined {
    const one = request as FastifyRequest;
    if (request.headers[FROM_THE_INTERNET] !== undefined || validatedHost(one, policy) === undefined)
      return 'forbidden';
    const fetchSite = request.headers['sec-fetch-site'];
    if (fetchSite !== undefined) {
      const sites = (Array.isArray(fetchSite) ? fetchSite : [fetchSite])
        .flatMap((value) => value.split(','))
        .map((value) => value.trim().toLowerCase())
        .filter((value) => value !== '');
      if (sites.some((value) => value === 'cross-site')) return 'forbidden';
    }
    if ((change || request.headers.origin !== undefined) && !isSameOrigin(one, policy)) return 'forbidden';
    return undefined;
  }

  // Everything a device has open, so that removing it ends all of it at once.
  interface Open {
    device: string;
    tag: string;
    counted: boolean;
    active(): boolean;
    close(): void;
  }
  const open = new Set<Open>();
  function enter(
    device: Device,
    company: Company,
    close: () => void,
    counted: boolean,
    active: () => boolean = () => true,
  ): (() => void) | undefined {
    const limit = counted ? MOST_OPEN : MOST_IN_FLIGHT;
    if ([...open].filter((one) => one.counted === counted && one.device === device.id).length >= limit)
      return undefined;
    const one = { device: device.id, tag: company.tag, counted, active, close };
    open.add(one);
    return () => void open.delete(one);
  }
  function closeAll(gone: (one: Open) => boolean): void {
    for (const one of [...open]) if (gone(one)) one.close();
  }
  const companies =
    opts.companies ??
    createCompanies(store, {
      ...(opts.clock === undefined ? {} : { clock: opts.clock }),
      onDeviceRemoved: (company, device) => removedFromCompany(company.tag, device.id),
    });
  function removedFromCompany(tag: string, deviceId: string): void {
    closeAll((one) => one.device === deviceId && one.tag === tag && one.active());
    companies.forgetFor?.(tag, deviceId);
  }
  async function remove(id: string): Promise<{ owed: string[] } | undefined> {
    if (store.removeDevice(id) === undefined) return undefined;
    closeAll((one) => one.device === id);
    companies.forget({ id });
    return { owed: await companies.settle(id) };
  }

  const signedIn = (request: Pick<FastifyRequest, 'headers'>): Device | undefined => {
    const token = bearerToken(request.headers.authorization);
    return token === undefined ? undefined : store.signedIn(token);
  };

  app.setNotFoundHandler((_request, reply) => void refuse(reply, 'not_found'));
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof CompanyRefused) return refuse(reply, error.code);
    const status = (error as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) return refuse(reply, 'invalid_input');
    request.log.error({ err: error, route: request.routeOptions.url }, 'the shared page failed');
    return reply.code(500).send({ error: { code: 'internal_error', message: 'internal error' } });
  });
  app.addHook('onResponse', async (request, reply) => {
    const { tag, name } = passedOn.get(request) ?? {};
    request.log.info(
      {
        method: request.method,
        ...(tag === undefined ? {} : { company: tag }),
        route: name ?? request.routeOptions.url ?? null,
        statusCode: reply.statusCode,
      },
      'request completed',
    );
  });
  app.addHook('onRequest', async (request, reply) => {
    // The page and its files hold nothing, and a browser asks for some of them in ways of its own.
    const page = request.method === 'GET' && request.routeOptions.url?.startsWith('/ui') === true && !isCall(request);
    const { origin: _origin, ...rest } = request.headers;
    const problem = checked(page ? { headers: rest, socket: request.socket } : request, request.method !== 'GET');
    if (problem !== undefined) {
      request.log.warn({ method: request.method, route: request.routeOptions.url }, 'refused by its Host or Origin');
      return refuse(reply, problem);
    }
    if (request.method === 'GET' && oddPage(request.raw.url ?? '')) return refuse(reply, 'invalid_input');
    return undefined;
  });

  // The page. No service worker here (D250): one of an older page would answer for it.
  registerUiShell(app, { door: true, ...(opts.dist === undefined ? {} : { dist: opts.dist }) });
  app.get('/health', async () => ({ status: 'ok', version }));

  // Signing in, and the devices.
  const attempts = createAttemptLimiter({
    onLock: () => app.log.warn('five wrong codes; locked for a minute'),
    ...(opts.clock === undefined ? {} : { clock: opts.clock }),
  });
  let tries: number[] = [];
  app.post('/door/v1/session', { bodyLimit: 1024 }, async (request, reply) => {
    const elapsed = relClock();
    tries = [...tries.filter((at) => at <= elapsed && elapsed - at < ATTEMPT_WINDOW_MS), elapsed];
    if (tries.length > MOST_CODES || attempts.locked()) return refuse(reply, 'rate_limited');
    const body = signInBody.safeParse(request.body);
    if (!body.success) return refuse(reply, 'invalid_input');
    const pending = redeemPairing(store.folder, body.data.code, new Date(clock()));
    if (pending === undefined) {
      await attempts.failed();
      return refuse(reply, attempts.locked() ? 'rate_limited' : 'unauthorized');
    }
    const { token, device } = store.addDevice({
      label: body.data.device ?? pending.name ?? 'browser',
      remember: body.data.remember === true,
      installed: body.data.installed === true,
    });
    return reply
      .header('cache-control', 'no-store')
      .send({ token, id: device.id, expires_at: new Date(endOf(device)).toISOString() });
  });

  /** A route of the door's own for a signed-in device. */
  const own = (method: 'GET' | 'POST', url: string, answer: (body: unknown, device: Device) => Promise<unknown>) =>
    app.route({
      method,
      url,
      bodyLimit: 1024,
      onRequest: async (request, reply) => (signedIn(request) ? undefined : refuse(reply, 'door_signed_out')),
      handler: async (request, reply) => {
        const device = signedIn(request);
        if (device === undefined) return refuse(reply, 'door_signed_out');
        const said = await answer(request.body, device);
        if (said === undefined) return refuse(reply, 'invalid_input');
        return reply.header('cache-control', 'no-store').send(said);
      },
    });
  own('GET', '/door/v1/companies', async () => ({ companies: await companies.list() }));
  own('GET', '/door/v1/devices', async (_body, device) => ({ devices: devicesView(store, device.id) }));
  own('POST', '/door/v1/devices/rename', async (body) => {
    const asked = renameBody.safeParse(body);
    return asked.success && store.renameDevice(asked.data.id, asked.data.label) ? { ok: true } : undefined;
  });
  own('POST', '/door/v1/devices/remove', async (body) => {
    const asked = removeBody.safeParse(body);
    const gone = asked.success ? await remove(asked.data.id) : undefined;
    return gone === undefined ? undefined : { ok: true, ...gone };
  });

  // The calls of a company. Which one, and which of its routes, is read from the path as it came.
  const passedOn = new WeakMap<object, { tag: string; name: string }>();
  app.register(async (calls) => {
    // The body stays a stream: it is the company that reads it.
    calls.removeAllContentTypeParsers();
    calls.addContentTypeParser('*', (_request, _payload, done) => done(null));
    for (const url of ['/ui/c/:tag/api/*', '/ui/c/:tag/health']) {
      calls.route({
        method: ['GET', 'POST'],
        url,
        bodyLimit: Number.MAX_SAFE_INTEGER,
        handler: async (request, reply) => {
          const device = signedIn(request);
          if (device === undefined) return refuse(reply, 'door_signed_out');
          const found = targetOf(request.raw.url ?? '');
          if (found === undefined) return refuse(reply, 'invalid_input');
          const decision = decide(request.method, found.path);
          if (decision !== undefined) passedOn.set(request, { tag: found.tag, name: decision.name });
          const company = store.company(found.tag);
          if (company === undefined) return refuse(reply, 'company_unknown');
          return pass(request, reply, { device, company, decision, path: `${found.path}${found.query}` });
        },
      });
    }
  });

  async function pass(
    request: FastifyRequest,
    reply: FastifyReply,
    asked: { device: Device; company: Company; decision: Decision; path: string },
  ): Promise<FastifyReply> {
    const { device, company, decision } = asked;
    if (decision === undefined) return refuse(reply, 'not_found');
    if ('refused' in decision) return refuse(reply, 'not_through_door', decision.refused);
    const { method, url, stream, socket } = decision.pass;
    if (socket) return refuse(reply, 'not_found');
    if (url === '/health') {
      if (!(await companies.up(company))) return refuse(reply, 'company_down');
      return reply.header('cache-control', 'no-store').send({ status: 'ok', version });
    }
    const leave = enter(
      device,
      company,
      () => reply.raw.destroy(),
      stream === true,
      () => reply.raw.headersSent,
    );
    if (leave === undefined) return refuse(reply, 'rate_limited', 'Too many of these are open on this device.');
    try {
      companies.renewSoon(device);
      await forward({
        companies,
        company,
        device,
        method,
        path: asked.path,
        request,
        reply,
        ...(opts.bodyTimeoutMs === undefined ? {} : { bodyTimeoutMs: opts.bodyTimeoutMs }),
      });
      return reply;
    } catch (error) {
      if (error instanceof CompanyRefused && error.code === 'company_removed_device')
        removedFromCompany(company.tag, device.id);
      throw error;
    } finally {
      leave();
    }
  }

  // Sockets come past Fastify: the same checks, in the same order, on the bare request.
  const sockets = createSockets({
    companies,
    signedIn: store.signedIn,
    company: store.company,
    enter: (device, company, close, active) => enter(device, company, close, true, active),
    onCompanyRemoved: removedFromCompany,
    ...(opts.helloMs === undefined ? {} : { helloMs: opts.helloMs }),
    ...(opts.mostUnknownPerIp === undefined ? {} : { mostUnknownPerIp: opts.mostUnknownPerIp }),
  });
  app.server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    const answer = (statusLine: string) =>
      void socket.end(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    const method = request.method ?? 'GET';
    const found = targetOf(request.url ?? '');
    const decision = found && decide('GET', found.path);
    const taken = decision !== undefined && 'pass' in decision && decision.pass.socket === true;
    const validUpgrade =
      String(request.headers.upgrade ?? '').toLowerCase() === 'websocket' &&
      typeof request.headers['sec-websocket-key'] === 'string' &&
      /^[+/0-9A-Za-z]{22}==$/.test(request.headers['sec-websocket-key']) &&
      request.headers['sec-websocket-version'] === '13';
    let status = 403;
    if (method !== 'GET') {
      status = 405;
      answer('405 Method Not Allowed');
    } else if (checked(request as unknown as FastifyRequest, true) !== undefined) {
      status = 403;
      answer('403 Forbidden');
    } else if (found === undefined || !taken || store.company(found.tag) === undefined) {
      status = 404;
      answer('404 Not Found');
    } else if (!validUpgrade) {
      status = 400;
      answer('400 Bad Request');
    } else if (sockets.accept(request, socket, head, { tag: found.tag, path: `${found.path}${found.query}` })) {
      status = 101;
    } else {
      status = 503;
      answer('503 Service Unavailable');
    }
    app.log.info(
      { method, company: found?.tag ?? null, route: decision?.name ?? null, statusCode: status },
      'socket asked for',
    );
  });

  // A command at the terminal changes the same files: what it took away ends here within a second.
  const watch = setInterval(() => {
    try {
      store.dropExpired();
      const devices = new Set(store.devices().map(({ id }) => id));
      const tags = new Set(store.companies().map(({ tag }) => tag));
      const vanishedDevices = new Set<string>();
      for (const one of open) if (!devices.has(one.device)) vanishedDevices.add(one.device);
      closeAll((one) => !devices.has(one.device) || !tags.has(one.tag));
      for (const id of vanishedDevices) companies.forget({ id });
      companies.prune?.(devices, tags);
    } catch (error) {
      app.log.error({ err: error }, 'the files of the shared page could not be read');
    }
  }, opts.watchMs ?? WATCH_MS);
  const settle = setInterval(() => void companies.settle().catch(() => undefined), opts.watchMs ?? SETTLE_MS);
  watch.unref();
  settle.unref();
  app.addHook('preClose', async () => {
    clearInterval(watch);
    clearInterval(settle);
    closeAll(() => true);
    sockets.close();
  });
  return app;
}

/** The company and its own path of a raw address; undefined for one that is odd or names no company. */
function targetOf(url: string): { tag: string; path: string; query: string } | undefined {
  const at = url.indexOf('?');
  const path = at === -1 ? url : url.slice(0, at);
  const found = companyPath(path);
  if (found === undefined || oddPath(path)) return undefined;
  return { tag: found.tag, path: found.rest, query: at === -1 ? '' : url.slice(at) };
}

/**
 * True for a path below a company that could be read as one of its calls written another way. A screen may have
 * something escaped in its own address, which only the page reads; the first part, which tells the two apart, may not.
 */
function oddPage(url: string): boolean {
  const path = url.split('?', 1)[0] ?? '';
  if (!path.startsWith('/ui/c/')) return false;
  const [tag = '', first = ''] = path.slice('/ui/c/'.length).split('/', 2);
  return `${tag}${first}`.includes('%') || oddPath(path.replace(/%[0-9A-Fa-f]{2}/g, ''));
}

/** Whether the request is a call to a company rather than a page below its path. */
function isCall(request: FastifyRequest): boolean {
  return /^\/ui\/c\/:tag\//.test(request.routeOptions.url ?? '');
}

export interface DeviceView {
  id: string;
  label: string;
  created_at: string;
  last_used_at: string;
  this_one: boolean;
  /** Companies that still have to hear that it was removed. */
  owed: string[];
}

/** The signed-in devices, then the removed ones a company has not heard of yet. */
export function devicesView(store: DoorStore, current?: string): DeviceView[] {
  const devices = store.devices().map((one) => ({
    id: one.id,
    label: one.label,
    created_at: one.createdAt,
    last_used_at: one.lastUsedAt,
    this_one: one.id === current,
    owed: [] as string[],
  }));
  const gone = new Map<string, DeviceView>();
  for (const one of store.owed()) {
    const view = gone.get(one.device) ?? {
      id: one.device,
      label: one.label,
      created_at: one.at,
      last_used_at: one.at,
      this_one: false,
      owed: [],
    };
    view.owed.push(store.company(one.tag)?.name ?? one.tag);
    gone.set(one.device, view);
  }
  return [...devices, ...gone.values()];
}
