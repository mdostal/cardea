// s24-screen-shell, S24.07: the call screen comes from the operator listener only. With both listeners up, the
// operator listener answers `/ui/screen/<id>` with the app (a client route: `index.html`, so a reload or a second
// monitor's window works); the guest (public) listener serves no part of it, at any address.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAdapterMechanism, startService } from '../../src/core/main.js';
import { createLogger } from '../../src/log/logger.js';
import { initialised } from '../control/ui/support.js';
import { CHANNEL, fakeInstance, routedDescriptor } from '../public/support.js';

const PAGE =
  '<!doctype html><html lang="en"><head><title>Cardea</title></head><body><div id="root"></div></body></html>\n';
const SCREEN_PATHS = [
  '/screen',
  '/screen/mtg_example',
  '/screen/mtg_example?receptionist=front-desk',
  '/ui/screen',
  '/ui/screen/mtg_example',
  '/ui/screen/mtg_example?receptionist=front-desk',
  '/api/v1/operations/screen.show',
];

describe('S24.07 the call screen is not on the guest listener', () => {
  it('operator listener serves /ui/screen, the public listener 404s every screen address', async () => {
    const dist = mkdtempSync(join(tmpdir(), 'ui-screen-dist-'));
    writeFileSync(join(dist, 'index.html'), PAGE);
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
      uiDist: dist,
    });
    try {
      const page = await fetch(`${service.operatorUrl}/ui/screen/mtg_example?receptionist=front-desk`);
      expect(page.status).toBe(200);
      expect(await page.text()).toBe(PAGE);

      expect(service.publicUrl).toBeDefined();
      for (const method of ['GET', 'POST'] as const) {
        for (const path of SCREEN_PATHS) {
          const response = await fetch(`${service.publicUrl}${path}`, { method });
          expect(response.status, `${method} ${path}`).toBe(404);
          expect(await response.text(), `${method} ${path}`).toBe('{"error":"not_found"}');
          expect(response.headers.get('content-type') ?? '', path).not.toMatch(/html|javascript/);
        }
      }
    } finally {
      await service.close();
    }
  });
});
