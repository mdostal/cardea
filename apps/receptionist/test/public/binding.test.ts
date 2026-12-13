import { describe, expect, it } from 'vitest';
import { PUBLIC_NOT_FOUND_BODY } from '../../src/http/public.js';
import { createRouteBindings } from '../../src/public/binding.js';
import { newRouteId, parseRouteId } from '../../src/public/route-id.js';
import type { HomePath } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { addReceptionist, makeHome, onCleanup } from '../store/fixtures.js';
import { FAKE_ADAPTER, type FakeInstance, fakeInstance, mountedServer, send } from './support.js';

/** A home with two receptionists, the real registry store and bindings over it. */
async function twoReceptionists() {
  const home: HomePath = makeHome();
  const system = await openSystemStore(home);
  onCleanup(() => system.close());
  const studio = await addReceptionist(home, system, 'studio');
  const annex = await addReceptionist(home, system, 'annex');
  const bindings = createRouteBindings(system);
  const instances: Record<string, FakeInstance> = { studio: fakeInstance('studio'), annex: fakeInstance('annex') };
  const server = await mountedServer({
    resolveBinding: (routeId) => bindings.resolveBinding(routeId),
    resolve: async (scopeId) => {
      const instance = Object.hasOwn(instances, scopeId) ? instances[scopeId] : undefined;
      return instance === undefined
        ? { ok: false, reason: 'unknown scope' }
        : { ok: true, adapterId: FAKE_ADAPTER.adapterId, instance };
    },
  });
  return { system, studio, annex, bindings, instances, server };
}

describe('S1.71 binding by opaque route id', () => {
  it('one id, one receptionist', async () => {
    const { system, studio, annex, bindings, instances, server } = await twoReceptionists();
    const forStudio = await bindings.bindRoute({ receptionistId: studio.id }, FAKE_ADAPTER.adapterId);
    const forAnnex = await bindings.bindRoute({ receptionistId: annex.id }, FAKE_ADAPTER.adapterId);

    expect(parseRouteId(forStudio.routeId)).toBe(forStudio.routeId);
    expect(forStudio.routeId).not.toBe(forAnnex.routeId);
    expect(forStudio).toEqual({
      routeId: forStudio.routeId,
      receptionistId: studio.id,
      scopeId: 'studio',
      adapterId: FAKE_ADAPTER.adapterId,
    });
    // The id carries nothing of the receptionist.
    for (const part of ['studio', 'annex', studio.id.slice(0, 8)]) expect(forStudio.routeId).not.toContain(part);

    // Binding again returns the same id: one per receptionist and adapter.
    expect(await bindings.bindRoute({ receptionistId: studio.id }, FAKE_ADAPTER.adapterId)).toEqual(forStudio);
    const other = await bindings.bindRoute({ receptionistId: studio.id }, 'channel.other');
    expect(other.routeId).not.toBe(forStudio.routeId);
    await expect(
      bindings.bindRoute({ receptionistId: '00000000-0000-4000-8000-000000000000' }, FAKE_ADAPTER.adapterId),
    ).rejects.toThrow(/no receptionist/);
    await expect(bindings.bindRoute({ receptionistId: 'studio' }, FAKE_ADAPTER.adapterId)).rejects.toThrow(
      /no receptionist/,
    );

    expect(await bindings.resolveBinding(forStudio.routeId)).toEqual(forStudio);
    expect(await bindings.resolveBinding(forAnnex.routeId)).toEqual(forAnnex);
    expect(await system.findRouteBinding(forAnnex.routeId)).toMatchObject({ slug: 'annex', receptionistId: annex.id });

    // A request on one id reaches exactly that receptionist's adapter.
    const toStudio = await send(`${server.url}/hooks/${forStudio.routeId}/voice`, { method: 'POST', body: 'a=1' });
    expect(toStudio).toMatchObject({ status: 200, body: 'handled by studio' });
    expect(instances.studio?.requests).toHaveLength(1);
    expect(instances.annex?.requests).toHaveLength(0);
    expect(instances.studio?.requests[0]).toMatchObject({
      method: 'POST',
      routeId: forStudio.routeId,
      pathSuffix: 'voice',
      path: `/hooks/${forStudio.routeId}/voice`,
      query: '',
    });

    const toAnnex = await send(`${server.url}/hooks/${forAnnex.routeId}/status?call=1&x=%20y`);
    expect(toAnnex).toMatchObject({ status: 200, body: 'handled by annex' });
    expect(instances.studio?.requests).toHaveLength(1);
    expect(instances.annex?.requests).toHaveLength(1);
    expect(instances.annex?.requests[0]).toMatchObject({ method: 'GET', query: 'call=1&x=%20y' });
    expect(instances.annex?.requests[0]?.rawBody).toBeUndefined();
    expect(server.faults).toEqual([]);
  });

  it('all unknown shapes look the same', async () => {
    const { studio, annex, bindings, instances, server } = await twoReceptionists();
    const bound = await bindings.bindRoute({ receptionistId: studio.id }, FAKE_ADAPTER.adapterId);
    // Bound to an adapter that is not the one the receptionist runs now.
    const stale = await bindings.bindRoute({ receptionistId: annex.id }, 'channel.other');
    const id = bound.routeId;

    const unknownPath = await send(`${server.url}/nothing/here`);
    expect(unknownPath.status).toBe(404);
    expect(unknownPath.body).toBe(PUBLIC_NOT_FOUND_BODY);

    const shapes: [string, string, string][] = [
      ['an unknown id', 'POST', `/hooks/${newRouteId()}/voice`],
      ['an unknown id, GET', 'GET', `/hooks/${newRouteId()}/status`],
      ['a malformed id', 'POST', `/hooks/${id.slice(0, 25)}/voice`],
      ['an uppercase id', 'POST', `/hooks/${id.toUpperCase()}/voice`],
      ['an id with a trailing character', 'POST', `/hooks/${id}a/voice`],
      ['a slug', 'POST', '/hooks/studio/voice'],
      ['the other slug', 'GET', '/hooks/annex/status'],
      ['a receptionist id', 'POST', `/hooks/${studio.id}/voice`],
      ['a suffix the adapter did not declare', 'POST', `/hooks/${id}/missing`],
      ['a malformed suffix', 'POST', `/hooks/${id}/Voice`],
      ['a method the template did not declare', 'GET', `/hooks/${id}/voice`],
      ['a POST to a GET template', 'POST', `/hooks/${id}/status`],
      ['a method outside GET and POST', 'PUT', `/hooks/${id}/voice`],
      ['a DELETE', 'DELETE', `/hooks/${id}/voice`],
      ['a ws template asked for over plain http', 'GET', `/ws/${id}/relay`],
      ['a ws template asked for under the http prefix', 'GET', `/hooks/${id}/relay`],
      ['an http template asked for under the ws prefix', 'GET', `/ws/${id}/status`],
      ['a path one segment short', 'POST', `/hooks/${id}`],
      ['a path one segment long', 'POST', `/hooks/${id}/voice/extra`],
      ['an id bound to an adapter the receptionist no longer runs', 'POST', `/hooks/${stale.routeId}/voice`],
      ['an operator path', 'GET', '/api/v1/status'],
      ['an unknown path under the ping prefix', 'GET', '/_cardea/status'],
      ['the ping path with another method', 'POST', '/_cardea/ping'],
    ];
    for (const [what, method, path] of shapes) {
      const answer = await send(`${server.url}${path}`, { method, ...(method === 'POST' ? { body: 'x=1' } : {}) });
      expect(answer, what).toEqual(unknownPath);
    }
    // Nothing above reached a handler, and the bound id still works.
    expect(instances.studio?.requests).toHaveLength(0);
    expect(instances.annex?.requests).toHaveLength(0);
    expect((await send(`${server.url}/hooks/${id}/voice`, { method: 'POST', body: 'x=1' })).status).toBe(200);
  });

  it('a handler that throws, an unavailable adapter and a failing lookup are the same refusal, and are reported', async () => {
    const id = newRouteId();
    const broken = fakeInstance('broken', {
      http: {
        voice: async () => {
          throw new Error('handler fault');
        },
        plain: async () => ({ status: 99 }),
      },
    });
    let lookupFails = false;
    let available = true;
    const server = await mountedServer({
      resolveBinding: async (routeId) => {
        if (lookupFails) throw new Error('registry unreadable');
        return routeId === id ? { scopeId: 'studio', adapterId: FAKE_ADAPTER.adapterId } : undefined;
      },
      resolve: async () =>
        available
          ? { ok: true, adapterId: FAKE_ADAPTER.adapterId, instance: broken }
          : { ok: false, reason: 'channel unavailable in studio: no adapter configured' },
    });
    const unknownPath = await send(`${server.url}/nothing/here`);

    expect(await send(`${server.url}/hooks/${id}/voice`, { method: 'POST', body: 'x' })).toEqual(unknownPath);
    expect(await send(`${server.url}/hooks/${id}/plain`, { method: 'POST', body: 'x' })).toEqual(unknownPath);
    expect(server.faults.map((fault) => [fault.stage, fault.adapterId])).toEqual([
      ['handler', FAKE_ADAPTER.adapterId],
      ['response', FAKE_ADAPTER.adapterId],
    ]);

    available = false;
    expect(await send(`${server.url}/hooks/${id}/status`)).toEqual(unknownPath);
    lookupFails = true;
    expect(await send(`${server.url}/hooks/${id}/status`)).toEqual(unknownPath);
    expect(server.faults.at(-1)).toMatchObject({ stage: 'binding' });
    expect(JSON.stringify(unknownPath)).not.toMatch(/studio|channel|registry|fault/);
  });
});
