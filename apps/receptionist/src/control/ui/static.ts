// The operator UI shell under `/ui/` (ui-auth-session, UI.32). `@fastify/static` serves the built
// `apps/operator-ui/dist`; a path that is not a file gets `index.html`, so a reload on a screen works.
// Trust rules: mounted on the operator listener only (the public server has no option for it); every
// response carries the CSP below, `nosniff` and `no-referrer`; the shell needs no token, because the
// browser has none until it signs in, and holds nothing but the built files. When `dist` is missing a
// plain page names the build command. The installed app's files (manifest, service worker) come from
// here too, so the public listener serves no part of the app (S12.01).
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

export const UI_PREFIX = '/ui/';

/** The routes of the shell; each needs no bearer token. */
export const UI_SHELL_ROUTES = ['/', '/ui', '/ui/', '/ui/*'] as const;

export const UI_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; " +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export const UI_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy': UI_CSP,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

/** `apps/operator-ui/dist`, from this file in `src/control/ui` or its build in `dist/control/ui`. */
export const DEFAULT_UI_DIST = fileURLToPath(new URL('../../../../operator-ui/dist', import.meta.url));

/**
 * The installed app (S12.01): the files a browser must check with the install on every open, so a new
 * version of the install reaches an installed app. The page itself, the service worker (served from
 * `/ui/`, so its scope is the app and nothing else on this listener) and the web manifest. Hashed
 * assets keep the default.
 */
export const UI_REVALIDATE = ['index.html', 'sw.js', 'manifest.webmanifest'] as const;

/** Top-level files a screen path must not stand in for: the page itself, and the worker, whose scope is its directory. */
const TOP_LEVEL_ONLY = ['index.html', 'sw.js'];

export const BUILD_COMMAND = 'npm run build --workspace @cardea/operator-ui';

const MISSING_PAGE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Cardea operator UI</title></head>' +
  `<body><p>The operator UI is not built. Run <code>${BUILD_COMMAND}</code> and reload this page.</p></body></html>\n`;

/** The file under `root` that `rel` names, when there is one and it stays inside `root`. */
function fileIn(root: string, rel: string): string | undefined {
  if (rel === '' || rel.includes('\0')) return undefined;
  const full = resolve(root, rel);
  if (!full.startsWith(root + sep)) return undefined;
  try {
    return statSync(full).isFile() ? full.slice(root.length + 1) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The file to send for `rel`: the file itself; for a screen path one level down or more, a built
 * asset or top-level file (manifest, icons) it names relatively (the bundle is built with base `./`,
 * so a page opened at `/ui/settings/setup` asks for `/ui/settings/manifest.webmanifest`); otherwise
 * `index.html`. A built asset that is not there is `undefined`: the request gets 404, not the page with 200, so a
 * browser holding an old version's file name sees it missing (PANT-3649).
 */
function pick(root: string, rel: string): string | undefined {
  const direct = fileIn(root, rel);
  if (direct !== undefined) return direct;
  const asset = rel.startsWith('assets/') ? 0 : rel.lastIndexOf('/assets/') + 1;
  if (asset > 0) {
    const nested = fileIn(root, rel.slice(asset));
    if (nested !== undefined) return nested;
  }
  if (rel.startsWith('assets/') || asset > 0) return undefined;
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  if (name !== rel && !TOP_LEVEL_ONLY.includes(name)) {
    const top = fileIn(root, name);
    if (top !== undefined) return top;
  }
  return 'index.html';
}

/**
 * The page with its files named from the app's own address. The bundle is built with base `./`; left so, the worker of
 * the version before an update answers a deep link with its old page, whose files at `/ui/start/assets/` it does not
 * have: a blank page until the new version takes over (PANT-3612).
 */
async function page(root: string, door: boolean): Promise<string> {
  const html = await readFile(resolve(root, 'index.html'), 'utf8');
  const own = html.replace(/(\b(?:href|src)=")\.\//g, `$1${UI_PREFIX}`);
  return door ? own.replace(/<head\b[^>]*>/i, (head) => `${head}${DOOR_MARK}`) : own;
}

/** How the page learns that it was served at the shared address of several companies (s51, D250). */
const DOOR_MARK = '<meta name="cardea-door" content="1">';

/** `door`: the shared address of several companies, whose page is marked and which has no service worker. */
export function registerUiShell(app: FastifyInstance, opts: { dist?: string; door?: boolean } = {}): void {
  const root = resolve(opts.dist ?? DEFAULT_UI_DIST);
  const built = existsSync(resolve(root, 'index.html'));
  app.register(async (scope) => {
    scope.addHook('onSend', async (_request, reply, payload) => {
      for (const [name, value] of Object.entries(UI_HEADERS)) reply.header(name, value);
      return payload;
    });
    if (built) await scope.register(fastifyStatic, { root, serve: false, dotfiles: 'deny', index: false });
    // The bare address is what a person types.
    scope.get('/', async (_request, reply) => reply.redirect(UI_PREFIX));
    scope.get('/ui', async (_request, reply) => reply.redirect(UI_PREFIX));
    for (const url of ['/ui/', '/ui/*']) {
      scope.get(url, async (request, reply) => {
        if (!built) return reply.type('text/html; charset=utf-8').send(MISSING_PAGE);
        const rel = (request.params as { '*'?: string })['*'] ?? '';
        const file = pick(root, rel);
        if (file === undefined || (opts.door === true && file === 'sw.js'))
          return reply.code(404).type('text/plain; charset=utf-8').send('Not found\n');
        // `file` is not the text of the request: pick() gives back a path that fileIn() resolved, found inside
        // `root` and saw to be a regular file, or nothing. `@fastify/static` refuses a path that leaves its root
        // as well. The rule below is written for Express and does not see either check.
        // `@fastify/static` writes its own `cache-control` unless told not to.
        // nosemgrep: javascript.express.security.audit.express-res-sendfile.express-res-sendfile
        if (!(UI_REVALIDATE as readonly string[]).includes(file)) return reply.sendFile(file);
        reply.header('cache-control', 'no-cache');
        if (file === 'index.html')
          return reply.type('text/html; charset=utf-8').send(await page(root, opts.door === true));
        return reply.sendFile(file, { cacheControl: false });
      });
    }
  });
}
