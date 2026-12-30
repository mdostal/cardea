// UI.32: the operator listener serves the built operator UI under `/ui/` with the CSP and the two
// security headers, falls back to `index.html` for a screen path, and names the build command when
// nothing is built. The public listener has no UI at all.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILD_COMMAND, UI_CSP } from '../../../src/control/ui/static.js';
import { createAdapterMechanism, startService } from '../../../src/core/main.js';
import { createPublicServer } from '../../../src/http/public.js';
import { createLogger } from '../../../src/log/logger.js';
import { track } from '../../http/support.js';
import { CHANNEL, fakeInstance, routedDescriptor } from '../../public/support.js';
import { initialised, SAME_ORIGIN, uiServer } from './support.js';

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; " +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

function fakeDist(): string {
  const dist = mkdtempSync(join(tmpdir(), 'ui-dist-'));
  mkdirSync(join(dist, 'assets'));
  writeFileSync(
    join(dist, 'index.html'),
    '<!doctype html><title>Cardea</title><script type="module" src="./assets/app.js"></script>\n',
  );
  writeFileSync(join(dist, 'assets', 'app.js'), 'export const app = 1;\n');
  writeFileSync(join(dist, '.hidden'), 'not served\n');
  return dist;
}

function expectHeaders(headers: Record<string, unknown>, what: string): void {
  expect(headers['content-security-policy'], what).toBe(CSP);
  expect(headers['x-content-type-options'], what).toBe('nosniff');
  expect(headers['referrer-policy'], what).toBe('no-referrer');
}

describe('UI.32 the operator UI shell', () => {
  it('shell is served with its headers', async () => {
    expect(UI_CSP).toBe(CSP);
    const home = await initialised();
    const server = uiServer(home, { dist: fakeDist() });

    const index = await server.inject({ method: 'GET', url: '/ui/' });
    expect(index.statusCode).toBe(200);
    expect(index.headers['content-type']).toMatch(/^text\/html/);
    expect(index.body).toContain('<title>Cardea</title>');
    expect(index.body).toContain('src="/ui/assets/app.js"');
    expectHeaders(index.headers, '/ui/');

    const asset = await server.inject({ method: 'GET', url: '/ui/assets/app.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['content-type']).toMatch(/javascript/);
    expectHeaders(asset.headers, 'asset');

    // History fallback: a screen path is the shell; a relative asset from a deeper path still resolves.
    for (const url of ['/ui/devices', '/ui/calls/abc']) {
      const screen = await server.inject({ method: 'GET', url });
      expect(screen.statusCode, url).toBe(200);
      expect(screen.body, url).toContain('<title>Cardea</title>');
      expectHeaders(screen.headers, url);
    }
    expect((await server.inject({ method: 'GET', url: '/ui/calls/assets/app.js' })).body).toContain('export const app');

    const bare = await server.inject({ method: 'GET', url: '/ui' });
    expect(bare.statusCode).toBe(302);
    expect(bare.headers.location).toBe('/ui/');

    // Nothing outside dist, no dotfile.
    for (const url of ['/ui/../package.json', '/ui/%2e%2e/%2e%2e/package.json', '/ui/.hidden']) {
      const response = await server.inject({ method: 'GET', url });
      expect(response.body, url).not.toContain('not served');
      expect(response.body, url).not.toContain('"name"');
    }

    // The API is not given the shell's headers by accident, and does not serve HTML.
    const api = await server.inject({
      method: 'POST',
      url: '/api/v1/ui/session',
      headers: SAME_ORIGIN,
      payload: '{"code":"x"}',
    });
    expect(api.headers['content-type']).toMatch(/^application\/json/);

    // Not built: one plain page that names the build command, with the same headers.
    const missing = uiServer(home, { dist: join(tmpdir(), 'no-such-dist') });
    for (const url of ['/ui/', '/ui/devices']) {
      const page = await missing.inject({ method: 'GET', url });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain(BUILD_COMMAND);
      expectHeaders(page.headers, `missing ${url}`);
    }
  });

  it('a missing built file is 404, and an unknown page still opens the app (PANT-3649)', async () => {
    const home = await initialised();
    const server = uiServer(home, { dist: fakeDist() });
    for (const url of ['/ui/assets/gone-1234.js', '/ui/assets/gone.css', '/ui/calls/assets/gone.js', '/ui/assets/']) {
      const response = await server.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(404);
      expect(response.body, url).not.toContain('<title>Cardea</title>');
      expectHeaders(response.headers, url);
    }
    for (const url of ['/ui/no-such-page', '/ui/no/such/page', '/ui/assetsish', '/ui/settings/my-assets']) {
      const response = await server.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(200);
      expect(response.body, url).toContain('<title>Cardea</title>');
    }
  });

  it('public listener has no ui', async () => {
    const open = track(createPublicServer());
    for (const url of ['/ui', '/ui/', '/ui/index.html', '/ui/devices', '/meet-panel']) {
      expect((await open.inject({ method: 'GET', url })).statusCode, url).toBe(404);
    }
    expect(
      (await open.inject({ method: 'POST', url: '/api/v1/ui/session', headers: SAME_ORIGIN, payload: '{}' }))
        .statusCode,
    ).toBe(404);

    for (const name of ['code', 'pass', 'meeting', 'notes', 'stop', 'ask'])
      expect(
        (await open.inject({ method: 'POST', url: `/api/v1/panel/${name}`, headers: SAME_ORIGIN, payload: '{}' }))
          .statusCode,
        name,
      ).toBe(404);

    // The running service, with the public listener on: the UI is on the operator listener only. The
    // public listener starts only when an adapter declares routes, so one fake channel adapter does.
    const home = await initialised();
    const adapter = routedDescriptor('channel.fake', (scopeId) => fakeInstance(scopeId));
    const mechanism = createAdapterMechanism({
      env: {},
      capabilities: [CHANNEL],
      adapters: [adapter],
      choose: (_scopeId, capability) =>
        capability === CHANNEL ? { adapterId: adapter.id, settings: {}, revision: 1 } : null,
    });
    const service = await startService({
      home,
      logger: createLogger({ level: 'silent' }),
      config: { operator: { host: '127.0.0.1', port: 0 }, public: { host: '127.0.0.1', port: 0 } },
      mechanism,
      uiDist: fakeDist(),
    });
    try {
      expect(service.publicUrl).toBeDefined();
      for (const at of ['/ui/', '/meet-panel']) expect((await fetch(`${service.publicUrl}${at}`)).status, at).toBe(404);
      expect((await fetch(`${service.operatorUrl}/ui/`)).status).toBe(200);
    } finally {
      await service.close();
    }
  });
});
