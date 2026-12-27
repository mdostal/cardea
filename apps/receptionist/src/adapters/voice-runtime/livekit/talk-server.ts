// The browser talk page's server (s1-livekit-runtime, S1.105): a tiny HTTP server on a random loopback
// port, separate from the operator listener and its bearer authentication. `GET /talk/<slug>?t=<token>`
// serves the page once per one-time token; the token is bound to the receptionist's slug and one room
// and is valid for ten minutes. Host and Origin must name a loopback address. The page script and the
// LiveKit client bundle are served from disk (the bundle from `node_modules`, no CDN). No LiveKit import:
// the room credential comes from the injected `join`.

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

/** How long a talk link stays usable. */
export const TALK_TOKEN_TTL_MS = 10 * 60 * 1000;

/** The one body every refused request gets, whatever the reason; it names nothing about the token. */
export const REFUSED_BODY = 'This talk link is not valid. Run `cardea talk --voice` for a new one.\n';
/** The page's inert JSON slot for the room credential; `null` until the server fills it. */
const CONFIG_OPEN = '<script type="application/json" id="talk-config">';
const CONFIG_SLOT = `${CONFIG_OPEN}null</script>`;
const NOT_FOUND_BODY = 'Not found.\n';

/** What the page needs to join its room; the access token is a LiveKit room credential. */
export interface TalkJoin {
  serverUrl: string;
  accessToken: string;
}

export interface TalkServerOptions {
  slug: string;
  /** The page, its script and the LiveKit client bundle, as file paths. */
  assets: { html: string; js: string; client: string };
  /** Mints the room credential for the browser; called once per accepted token. */
  join(room: string): Promise<TalkJoin>;
  clock?: { now(): number };
  ttlMs?: number;
  /** The loopback port to listen on (PANT-3634); a free one when absent. */
  port?: number;
}

export interface TalkServer {
  readonly port: number;
  /** A one-time link to the page for `room`. */
  issue(room: string): string;
  close(): Promise<void>;
}

interface Grant {
  slug: string;
  room: string;
  expiresAt: number;
}

/**
 * The page files under `apps/receptionist/web/` (the same depth from `src/` and `dist/`) and the
 * `livekit-client` UMD bundle's path in `node_modules`: the package's ESM entry is resolved and the UMD
 * bundle beside it in `dist/` is served. The bundle is a file to serve, never imported here.
 */
export function talkAssets(): TalkServerOptions['assets'] {
  const web = fileURLToPath(new URL('../../../../web/', import.meta.url));
  return {
    html: `${web}talk.html`,
    js: `${web}talk.js`,
    client: fileURLToPath(new URL('livekit-client.umd.js', import.meta.resolve('livekit-client'))),
  };
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** `host[:port]` names a loopback host on exactly this server's port. */
export function isLoopbackHost(value: string | undefined, port: number): boolean {
  if (value === undefined) return false;
  const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(value.trim().toLowerCase());
  if (!match) return false;
  const [, host, hostPort] = match;
  return LOOPBACK_HOSTS.has(host as string) && hostPort === String(port);
}

/** An absent Origin is a top-level navigation; a present one must be this loopback server. */
function originAllowed(origin: string | undefined, port: number): boolean {
  if (origin === undefined) return true;
  const match = /^http:\/\/(.+)$/.exec(origin.trim().toLowerCase());
  return match !== null && isLoopbackHost(match[1], port);
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

export async function startTalkServer(opts: TalkServerOptions): Promise<TalkServer> {
  if (!SLUG.test(opts.slug)) throw new Error('the talk server needs a receptionist slug');
  const clock = opts.clock ?? { now: () => Date.now() };
  const ttlMs = opts.ttlMs ?? TALK_TOKEN_TTL_MS;
  const html = readFileSync(opts.assets.html, 'utf8');
  if (!html.includes(CONFIG_SLOT)) throw new Error('the talk page has no config slot');
  const script = readFileSync(opts.assets.js);
  const client = readFileSync(opts.assets.client);
  const grants = new Map<string, Grant>();
  let port = 0;

  const send = (res: ServerResponse, status: number, type: string, body: string | Buffer) => {
    res.writeHead(status, {
      'content-type': type,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'content-security-policy':
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
        'connect-src ws://127.0.0.1:* http://127.0.0.1:* ws://localhost:* http://localhost:*; ' +
        "media-src 'self' blob: mediastream:; img-src 'self' data:; frame-ancestors 'none'",
    });
    res.end(body);
  };
  const refuse = (res: ServerResponse) => send(res, 403, 'text/plain; charset=utf-8', REFUSED_BODY);

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (!isLoopbackHost(req.headers.host, port) || !originAllowed(req.headers.origin, port)) return refuse(res);
    if (req.method !== 'GET') return refuse(res);
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    if (url.pathname === '/talk.js') return send(res, 200, 'text/javascript; charset=utf-8', script);
    if (url.pathname === '/livekit-client.js') return send(res, 200, 'text/javascript; charset=utf-8', client);
    const page = /^\/talk\/([^/]+)$/.exec(url.pathname);
    if (!page) return send(res, 404, 'text/plain; charset=utf-8', NOT_FOUND_BODY);

    const token = url.searchParams.get('t') ?? '';
    const grant = grants.get(token);
    // Any token presented is spent, whatever the outcome, so a refused link cannot be retried.
    grants.delete(token);
    if (grant === undefined || grant.slug !== page[1] || clock.now() >= grant.expiresAt) return refuse(res);

    const joined = await opts.join(grant.room);
    const config = JSON.stringify({ serverUrl: joined.serverUrl, accessToken: joined.accessToken })
      .replaceAll('<', '\\u003c')
      .replaceAll('>', '\\u003e')
      .replaceAll('&', '\\u0026');
    return send(
      res,
      200,
      'text/html; charset=utf-8',
      html.replace(CONFIG_SLOT, () => `${CONFIG_OPEN}${config}</script>`),
    );
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, 'text/plain; charset=utf-8', 'The talk page could not start.\n');
      else res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: opts.port ?? 0 }, () => resolve());
  });
  port = (server.address() as AddressInfo).port;

  return {
    port,
    issue(room) {
      const token = randomBytes(24).toString('base64url');
      grants.set(token, { slug: opts.slug, room, expiresAt: clock.now() + ttlMs });
      return `http://127.0.0.1:${port}/talk/${opts.slug}?t=${token}`;
    },
    close() {
      grants.clear();
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
