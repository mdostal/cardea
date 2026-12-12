// UI.12: listing live calls needs `read`; reading what was said needs `read_sensitive`. A token
// limited to one receptionist cannot read another's events, live or by call id.
import { describe, expect, it } from 'vitest';
import { operations } from '../../src/operations/index.js';
import type { Slug } from '../../src/store/slug.js';
import { context, homeWith, invoke } from '../calls-store/fixtures.js';
import { beginCall, liveSetup, playCall, withLiveCalls } from '../events-store/support.js';
import { apiClient, mcpClient } from '../support/control-clients.js';
import { SCENARIOS, type Scenario } from '../support/record-events.js';

const noFit = SCENARIOS.find((s) => s.name === 'no-fit-message') as Scenario;

describe('event scopes (UI.12)', () => {
  it('events need read_sensitive', async () => {
    const f = await homeWith(['studio']);
    const live = liveSetup();
    const deps = { home: f.home, services: withLiveCalls(f, live) };
    const run = await beginCall(live, await f.stores.get(f.slugs.studio as Slug), noFit);
    await run.turn();

    expect(operations.get('calls.live.list')?.scopes).toEqual(['read']);
    expect(operations.get('calls.events')?.scopes).toEqual(['read_sensitive']);

    for (const client of [apiClient(deps, { scopes: ['read'] }), mcpClient(deps, { scopes: ['read'] })]) {
      const call = 'post' in client ? client.post : client.callTool;
      const listed = await call('calls.live.list', { slug: 'studio' });
      expect(listed.status).toBe(200);
      const sessions = (listed.data as { sessions: Record<string, unknown>[] }).sessions;
      expect(sessions).toHaveLength(1);
      expect(sessions[0]).toMatchObject({
        session_id: run.sessionId,
        channel: { id: 'phone-test', kind: 'live' },
        runtime_id: 'fake-runtime',
        takeover_mode: 'model',
        recording_state: 'recording',
        controls: ['say', 'take', 'release', 'forward_now', 'end'],
        sensitive_withheld: true,
      });
      // No caller label without read_sensitive.
      expect(listed.untrusted).toEqual([]);

      const events = await call('calls.events', { slug: 'studio', session_id: run.sessionId });
      expect(events.status).toBe(403);
      expect(events.data).toBeUndefined();
    }

    // The handler refuses on its own too, whatever surface calls it.
    await expect(
      invoke({ ...context(f, ['read']), services: deps.services }, 'calls.events', {
        slug: 'studio',
        session_id: run.sessionId,
      }),
    ).rejects.toThrow(/read_sensitive/);

    const sensitive = apiClient(deps, { scopes: ['read', 'read_sensitive'] });
    expect((await sensitive.post('calls.events', { slug: 'studio', session_id: run.sessionId })).status).toBe(200);
    const withLabel = await sensitive.post('calls.live.list', { slug: 'studio' });
    expect(withLabel.untrusted?.map((u) => u.text)).toEqual([noFit.callerLabel]);
  });

  it("A cannot read B's events", async () => {
    const f = await homeWith(['alpha', 'beta']);
    const live = liveSetup();
    const deps = { home: f.home, services: withLiveCalls(f, live) };
    const alpha = await f.stores.get(f.slugs.alpha as Slug);
    const beta = await f.stores.get(f.slugs.beta as Slug);
    const finished = await playCall(live, beta, noFit);
    live.clock.advance(60_000);
    const ongoing = await beginCall(live, beta, noFit);
    await ongoing.turn();

    const onlyAlpha = { scopes: ['read', 'read_sensitive'] as const, receptionists: ['alpha'] };
    for (const client of [apiClient(deps, onlyAlpha), mcpClient(deps, onlyAlpha)]) {
      const call = 'post' in client ? client.post : client.callTool;
      for (const input of [
        { slug: 'beta', session_id: ongoing.sessionId },
        { slug: 'beta', call_id: finished.sessionId },
      ]) {
        const refused = await call('calls.events', input);
        expect(refused.status).toBe(403);
        expect(refused.data).toBeUndefined();
      }
      expect((await call('calls.live.list', { slug: 'beta' })).status).toBe(403);

      // Naming B's ids under A's slug finds nothing: each receptionist reads only its own file and journal.
      expect((await call('calls.live.list', { slug: 'alpha' })).data).toEqual({ sessions: [] });
      for (const input of [
        { slug: 'alpha', session_id: ongoing.sessionId },
        { slug: 'alpha', call_id: finished.sessionId },
      ]) {
        const missing = await call('calls.events', input);
        expect(missing.status).toBe(400);
        expect(missing.data).toBeUndefined();
      }
    }
    expect(await alpha.all('select * from call_events')).toEqual([]);

    // A token for B reads B's record.
    const forBeta = apiClient(deps, { scopes: ['read_sensitive'], receptionists: ['beta'] });
    const read = await forBeta.post('calls.events', { slug: 'beta', call_id: finished.sessionId });
    expect(read.status).toBe(200);
    expect((read.data as { source: string }).source).toBe('store');
  });
});
