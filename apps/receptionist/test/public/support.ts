// Shared set-up for the public mount tests: fake channel adapters that record what reaches them, a
// public server on a loopback ephemeral port that is closed after the test, and raw HTTP helpers.
// Route ids are generated per test; hosts are loopback only.
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AdapterDescriptor } from '@cardea/conversation';
import { toyAdapter } from '@cardea/conversation/testing';
import type { FastifyInstance } from 'fastify';
import type {
  PublicRequest,
  PublicResponse,
  PublicSocket,
  RoutedAdapterInstance,
} from '../../src/contracts/public-routes.js';
import { createPublicServer } from '../../src/http/public.js';
import { createMount, type MountDeps, type MountFault, type RoutedAdapter } from '../../src/public/mount.js';
import { onCleanup } from '../store/fixtures.js';

export const LOOPBACK = '127.0.0.1';

/** The capability the fake adapters belong to. */
export const CHANNEL = 'channel';

/** The templates of the fake channel adapters: a raw-body webhook, a status GET and a socket. */
export const FAKE_ROUTES = [
  { kind: 'http', method: 'POST', pathSuffix: 'voice', rawBody: true },
  { kind: 'http', method: 'POST', pathSuffix: 'plain' },
  { kind: 'http', method: 'GET', pathSuffix: 'status' },
  { kind: 'ws', method: 'GET', pathSuffix: 'relay' },
] as const;

export interface FakeInstance extends RoutedAdapterInstance {
  /** Names the instance in what it answers, so a test can tell which one handled a request. */
  label: string;
  requests: PublicRequest[];
  sockets: PublicSocket[];
  messages: string[];
}

/** An adapter instance whose handlers record every request and echo `label`. */
export function fakeInstance(
  label: string,
  overrides: Partial<RoutedAdapterInstance['routeHandlers']> = {},
): FakeInstance {
  const requests: PublicRequest[] = [];
  const sockets: PublicSocket[] = [];
  const messages: string[] = [];
  const answer = async (req: PublicRequest): Promise<PublicResponse> => {
    requests.push(req);
    return { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: `handled by ${label}` };
  };
  return {
    label,
    requests,
    sockets,
    messages,
    routeHandlers: {
      http: { voice: answer, plain: answer, status: answer, ...overrides.http },
      ws: {
        relay: (socket, req) => {
          requests.push(req);
          sockets.push(socket);
          socket.onMessage((text) => {
            messages.push(text);
            socket.send(`${label}:${text}`);
          });
        },
        ...overrides.ws,
      },
    },
  };
}

/** Pass as `routes` for a descriptor with no `routes` key at all. */
export const NO_ROUTES = Symbol('no routes');

/** A registry descriptor of a fake channel adapter that declares `routes`. */
export function routedDescriptor(
  id: `channel.${string}`,
  create: (scopeId: string) => unknown,
  routes: unknown = FAKE_ROUTES,
): AdapterDescriptor<string> {
  return {
    ...toyAdapter(`toy.${id.slice(CHANNEL.length + 1)}`),
    id,
    capability: CHANNEL,
    ...(routes === NO_ROUTES ? {} : { routes }),
    create: async (scope: { id: string }) => create(scope.id),
  } as unknown as AdapterDescriptor<string>;
}

export const FAKE_ADAPTER: RoutedAdapter = { adapterId: 'channel.fake', capability: CHANNEL, routes: FAKE_ROUTES };

export interface MountedServer {
  app: FastifyInstance;
  /** `http://127.0.0.1:<port>` */
  url: string;
  port: number;
  faults: MountFault[];
}

/** A public server with the mount built from `deps`, listening on loopback; closed after the test. */
export async function mountedServer(
  deps: Omit<MountDeps, 'adapters'> & { adapters?: MountDeps['adapters'] },
): Promise<MountedServer> {
  const faults: MountFault[] = [];
  const app = createPublicServer({
    mount: createMount({ adapters: [FAKE_ADAPTER], onFault: (fault) => faults.push(fault), ...deps }),
  });
  onCleanup(() => app.close());
  await app.listen({ host: LOOPBACK, port: 0 });
  const { port } = app.server.address() as AddressInfo;
  return { app, url: `http://${LOOPBACK}:${port}`, port, faults };
}

/** Bindings and instances held in memory: route id to scope, scope to the instance that serves it. */
export function memoryBindings(
  entries: Readonly<Record<string, { scopeId: string; instance: unknown; adapterId?: string }>>,
) {
  return {
    resolveBinding: async (routeId: string) => {
      const entry = Object.hasOwn(entries, routeId) ? entries[routeId] : undefined;
      return entry === undefined
        ? undefined
        : { scopeId: entry.scopeId, adapterId: entry.adapterId ?? FAKE_ADAPTER.adapterId };
    },
    resolve: async (scopeId: string, _capability: string) => {
      const entry = Object.values(entries).find((candidate) => candidate.scopeId === scopeId);
      return entry === undefined
        ? ({ ok: false, reason: 'not configured' } as const)
        : ({ ok: true, adapterId: entry.adapterId ?? FAKE_ADAPTER.adapterId, instance: entry.instance } as const);
    },
  };
}

export interface RawAnswer {
  status: number;
  body: string;
  /** Response headers without `date`, which changes by the second. */
  headers: Record<string, unknown>;
}

/** One HTTP request over a real socket, with the body sent as the exact bytes given. */
export function send(
  url: string,
  opts: { method?: string; headers?: Record<string, string>; body?: Buffer | string } = {},
): Promise<RawAnswer> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: opts.method ?? 'GET', headers: opts.headers ?? {}, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        const { date: _date, ...headers } = res.headers;
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), headers });
      });
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

/** A WebSocket handshake over a real socket: the status answered, or `upgraded`. The socket is closed. */
export function handshake(url: string): Promise<{ upgraded: boolean; status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, {
      agent: false,
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': Buffer.from('cardea-test-key!').toString('base64'),
      },
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve({ upgraded: true, status: res.statusCode ?? 0, body: '' });
    });
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () =>
        resolve({ upgraded: false, status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
      );
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

/** Resolves once `check` is true, polling; rejects after `timeoutMs`. */
export async function until(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('the condition did not become true in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
