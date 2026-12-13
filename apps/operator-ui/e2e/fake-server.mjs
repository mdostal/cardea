// A stand-in for the operator listener, for the browser smoke: it serves the built app from `dist`
// with the operator UI's Content-Security-Policy and answers a few operations with fixed sample data.
// Bound to 127.0.0.1 on a free port; nothing here reaches the network.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export const FAKE_TOKEN = 'tok_smoke_0123456789';
/** The pairing code the fake session route accepts, as `cardea ui pair` would print it. */
export const FAKE_CODE = 'ABCD-EFGH';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

const OPERATIONS = {
  'receptionist.list': () => ({
    data: {
      receptionists: [
        { slug: 'front-desk', level: 'screening' },
        { slug: 'studio', level: 'responding' },
      ],
    },
    untrusted: {},
  }),
};

function send(response, status, body, headers = {}) {
  response.writeHead(status, { 'cache-control': 'no-store', 'content-security-policy': CSP, ...headers });
  response.end(body);
}

const json = (response, status, body) =>
  send(response, status, JSON.stringify(body), { 'content-type': 'application/json' });

/** @param {{ dist?: string }} [options] */
export async function startFakeServer(options = {}) {
  const dist = options.dist ?? fileURLToPath(new URL('../dist', import.meta.url));
  /** @type {{ method: string; url: string; authorization: string | undefined }[]} */
  const requests = [];

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    requests.push({ method: request.method ?? 'GET', url: url.pathname, authorization: request.headers.authorization });

    if (url.pathname === '/api/v1/ui/session' && request.method === 'POST') {
      let body = '';
      for await (const chunk of request) body += chunk;
      let code = '';
      try {
        code = JSON.parse(body).code;
      } catch {}
      if (code !== FAKE_CODE)
        return json(response, 401, { error: { code: 'unauthorized', message: 'That code did not work.' } });
      return json(response, 200, {
        token: FAKE_TOKEN,
        id: 'ui_0123456789abcdef',
        expires_at: new Date(Date.now() + 12 * 3600_000).toISOString(),
        scopes: ['read', 'read_sensitive', 'write'],
        receptionists: ['front-desk', 'studio'],
      });
    }

    if (url.pathname.startsWith('/api/')) {
      if (request.headers.authorization !== `Bearer ${FAKE_TOKEN}`) {
        return json(response, 401, { error: { code: 'unauthorized', message: 'Sign in again.' } });
      }
      const name = url.pathname.slice('/api/v1/operations/'.length);
      const operation = request.method === 'POST' ? OPERATIONS[name] : undefined;
      if (!operation) return json(response, 404, { error: { code: 'not_found', message: 'Unknown operation.' } });
      return json(response, 200, operation());
    }

    // Static files from dist; any other path is a screen address and gets index.html.
    const path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    const file = extname(path) ? join(dist, path) : join(dist, 'index.html');
    if (!file.startsWith(dist)) return send(response, 403, 'forbidden');
    try {
      const body = await readFile(file);
      send(response, 200, body, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    } catch {
      send(response, 404, 'not found', { 'content-type': 'text/plain' });
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fake server: no port');
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve(undefined))),
  };
}
