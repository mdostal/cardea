import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EVENTS_STREAM_ROUTE } from '../../src/control/events-stream/index.js';
import { operatorRoutes } from '../../src/http/operator.js';
import { createPublicServer, PUBLIC_NOT_FOUND_BODY } from '../../src/http/public.js';
import { bearer, operatorServer, TOKEN, track } from '../http/support.js';

const snapshot = JSON.parse(readFileSync(new URL('../http/operator-routes.snapshot.json', import.meta.url), 'utf8'));
const boundaryTest = readFileSync(new URL('../boundary/public-imports.test.ts', import.meta.url), 'utf8');

describe('event stream isolation', () => {
  it('the public listener has no event stream', async () => {
    const publicServer = track(createPublicServer());
    await publicServer.ready();
    for (const url of [
      EVENTS_STREAM_ROUTE,
      `${EVENTS_STREAM_ROUTE}?slug=studio`,
      `${EVENTS_STREAM_ROUTE}?slug=studio&session=sess-0001`,
    ]) {
      const res = await publicServer.inject({
        method: 'GET',
        url,
        headers: { ...bearer(TOKEN), accept: 'text/event-stream', 'last-event-id': '1' },
      });
      expect(res.statusCode, url).toBe(404);
      expect(res.body).toBe(PUBLIC_NOT_FOUND_BODY);
      expect(res.headers['content-type'] ?? '').not.toContain('text/event-stream');
    }

    // The public import boundary forbids the stream's directory (planted cases live in that test).
    expect(boundaryTest).toMatch(/FORBIDDEN_DIRS = \[[^\]]*join\('control', 'events-stream'\)/);

    // The operator listener declares it, and the route snapshot lists it.
    const operator = operatorServer();
    await operator.ready();
    expect(snapshot).toContainEqual({ method: 'GET', url: EVENTS_STREAM_ROUTE });
    expect(operatorRoutes(operator)).toContainEqual({ method: 'GET', url: EVENTS_STREAM_ROUTE });
    // Behind the operator listener's own bearer check: no token is a 401 there too.
    expect((await operator.inject({ method: 'GET', url: `${EVENTS_STREAM_ROUTE}?slug=studio` })).statusCode).toBe(401);
  });
});
