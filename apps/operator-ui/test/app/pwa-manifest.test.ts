// @vitest-environment node
// S12.01: the real build, served by the real operator listener, is an installable app: the page
// links the manifest, the manifest names the app with the brand's colours from the design tokens and
// the Doorway Voice icons, and the page registers the service worker from the app's own directory.
// The public listener serves none of it. (`apps/receptionist/test/http/pwa-listener.test.ts` runs the
// same checks against the running service with both listeners up.)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { beforeAll, describe, expect, it } from 'vitest';
import { createPublicServer } from '../../../receptionist/src/http/public.ts';
import { initialised, uiServer } from '../../../receptionist/test/control/ui/support.ts';
import { track } from '../../../receptionist/test/http/support.ts';
import { buildApp } from '../support/build';

const TOKENS = fileURLToPath(new URL('../../../../.pHive/brand/tokens.json', import.meta.url));
const PUBLIC = fileURLToPath(new URL('../../public', import.meta.url));

interface Icon {
  src: string;
  sizes: string;
  type: string;
  purpose: string;
}

/** A colour role of the light theme, with its `{color.primitive.x}` reference resolved. */
function tokenColour(role: string): string {
  const tokens = JSON.parse(readFileSync(TOKENS, 'utf8'));
  const value = tokens.color.light[role].value as string;
  const primitive = value.match(/^\{color\.primitive\.([\w-]+)\}$/)?.[1];
  return primitive === undefined ? value : (tokens.color.primitive[primitive].value as string);
}

function pngSize(bytes: Buffer): string {
  expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
}

let dist = '';

beforeAll(async () => {
  dist = await buildApp();
}, 120_000);

const get = (server: FastifyInstance, url: string) => server.inject({ method: 'GET', url });

describe('S12.01 installable from the operator listener', () => {
  it('operator listener serves an installable app', async () => {
    const operator = uiServer(await initialised(), { dist });

    const page = await get(operator, '/ui/');
    expect(page.statusCode).toBe(200);
    const html = page.body;
    expect(html).toContain('<link rel="manifest" href="./manifest.webmanifest" />');
    expect(html).toContain(`<meta name="theme-color" content="${tokenColour('primary')}" />`);
    expect(html).toMatch(/<script id="vite-plugin-pwa:register-sw" src="\.\/registerSW\.js"><\/script>/);

    // The manifest: the app's name, its scope and start inside /ui/, its own window, the brand colours.
    const response = await get(operator, '/ui/manifest.webmanifest');
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/^application\/manifest\+json/);
    expect(response.headers['cache-control']).toBe('no-cache');
    const manifest = response.json() as Record<string, unknown>;
    expect(manifest).toMatchObject({
      id: '/ui/',
      name: 'Cardea',
      short_name: 'Cardea',
      start_url: '/ui/',
      scope: '/ui/',
      display: 'standalone',
      theme_color: tokenColour('primary'),
      background_color: tokenColour('bg'),
    });

    // The icons are the Doorway Voice exports checked in under public/ (`test/pwa/icons.test.ts`
    // regenerates them from `.pHive/brand/logo/`), each served as the PNG of the size it claims.
    const icons = manifest.icons as Icon[];
    expect(icons.map((icon) => `${icon.sizes} ${icon.purpose}`).sort()).toEqual([
      '192x192 any',
      '512x512 any',
      '512x512 maskable',
    ]);
    for (const icon of icons) {
      const file = await get(operator, `/ui/${icon.src}`);
      expect(file.statusCode, icon.src).toBe(200);
      expect(file.headers['content-type'], icon.src).toBe('image/png');
      expect(file.rawPayload.equals(readFileSync(join(PUBLIC, icon.src))), icon.src).toBe(true);
      expect(pngSize(file.rawPayload), icon.src).toBe(icon.sizes);
    }

    // The worker: registered from ./sw.js with scope ./ (that is /ui/, which holds the start address
    // and nothing of /api/), served fresh, and with a fetch handler as installing expects.
    const register = await get(operator, '/ui/registerSW.js');
    expect(register.statusCode).toBe(200);
    expect(register.body).toContain("navigator.serviceWorker.register('./sw.js', { scope: './' })");
    const worker = await get(operator, '/ui/sw.js');
    expect(worker.statusCode).toBe(200);
    expect(worker.headers['content-type']).toMatch(/javascript/);
    expect(worker.headers['cache-control']).toBe('no-cache');
    expect(worker.headers['service-worker-allowed']).toBeUndefined();
    expect(worker.body).toBe(readFileSync(join(dist, 'sw.js'), 'utf8'));
    expect(worker.body).toContain('precacheAndRoute(');
    const runtime = worker.body.match(/define\(\["\.\/(workbox-[\w-]+)"\]/)?.[1];
    expect((await get(operator, `/ui/${runtime}.js`)).statusCode).toBe(200);
  });

  it('public listener serves neither manifest nor worker', async () => {
    const open = track(createPublicServer());
    for (const url of [
      '/ui/',
      '/ui/manifest.webmanifest',
      '/ui/sw.js',
      '/ui/registerSW.js',
      '/ui/icon-192.png',
      '/manifest.webmanifest',
      '/sw.js',
      '/registerSW.js',
    ]) {
      const response = await get(open, url);
      expect(response.statusCode, url).toBe(404);
      expect(response.body, url).toBe('{"error":"not_found"}');
    }
  });
});
