// `cardea demo` (PANT-3399): the browser demo on this machine, for people who have not set Cardea up.
// It serves the demo build (`apps/operator-ui/dist-demo`: the real screens on a client that answers
// in the page, with example data and the recorded setup) on 127.0.0.1 and nothing else: no home, no
// token, no operations, no key. Every response carries the operator UI's CSP. The same files can be
// hosted as a static page; this server only spares people a web server of their own.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UI_HEADERS } from './static.js';

/** `apps/operator-ui/dist-demo`, from this file in `src/control/ui` or its build in `dist/control/ui`. */
export const DEFAULT_DEMO_DIST = fileURLToPath(new URL('../../../../operator-ui/dist-demo', import.meta.url));

export const DEMO_BUILD_COMMAND = 'npm run build:demo --workspace @cardea/operator-ui';

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json',
};

export interface DemoServer {
  url: string;
  close(): Promise<void>;
}

export interface DemoOptions {
  dist?: string;
  /** 127.0.0.1 unless a test says otherwise; the demo is for this machine. */
  host?: string;
  /** 0: any free port. */
  port?: number;
}

/** The file under `root` that the request path names, when it is one and stays inside `root`; else the page. */
function fileFor(root: string, pathname: string): string {
  let rel: string;
  try {
    rel = decodeURIComponent(pathname).replace(/^\/+/, '');
  } catch {
    return resolve(root, 'index.html');
  }
  if (rel === '' || rel.includes('\0')) return resolve(root, 'index.html');
  const full = resolve(root, rel);
  if (!full.startsWith(root + sep)) return resolve(root, 'index.html');
  try {
    return statSync(full).isFile() ? full : resolve(root, 'index.html');
  } catch {
    return resolve(root, 'index.html');
  }
}

export async function serveDemo(options: DemoOptions = {}): Promise<DemoServer> {
  const root = resolve(options.dist ?? DEFAULT_DEMO_DIST);
  if (!existsSync(resolve(root, 'index.html')))
    throw new Error(`The demo is not built. Run \`${DEMO_BUILD_COMMAND}\` in the Cardea folder, then run this again.`);
  const server = createServer((request, response) => {
    for (const [name, value] of Object.entries(UI_HEADERS)) response.setHeader(name, value);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    const file = fileFor(root, new URL(request.url ?? '/', 'http://demo').pathname);
    const body = readFileSync(file);
    response.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'content-length': body.length,
      'cache-control': 'no-cache',
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  });
  const host = options.host ?? '127.0.0.1';
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(options.port ?? 0, host, () => done());
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${host}:${port}/`,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
