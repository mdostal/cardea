import { createRegistry, createResolver, type ResolverChoice } from '@cardea/conversation';
import { testScope } from '@cardea/conversation/testing';
import { describe, expect, it } from 'vitest';
import { newRouteId } from '../../src/public/route-id.js';
import { CHANNEL, type FakeInstance, fakeInstance, mountedServer, routedDescriptor, send, until } from './support.js';

describe('S1.74 handlers are resolved per request', () => {
  it('swap takes effect on the next request', async () => {
    // The real registry and resolver over a fake channel adapter; each `create` is a new instance.
    const created: FakeInstance[] = [];
    const disposed: string[] = [];
    const adapter = routedDescriptor('channel.fake', (scopeId) => {
      const label = `${scopeId} #${created.length + 1}`;
      const instance = Object.assign(fakeInstance(label), {
        dispose: async () => {
          disposed.push(label);
        },
      });
      created.push(instance);
      return instance;
    });
    const registry = createRegistry({ capabilities: [CHANNEL], adapters: [adapter] });
    let choice: ResolverChoice | null = { adapterId: 'channel.fake', settings: {}, revision: 1 };
    const resolver = createResolver({
      registry,
      choose: () => choice,
      scopeFor: (scopeId, descriptor) => testScope(scopeId, descriptor.id),
    });

    const id = newRouteId();
    let lookups = 0;
    const server = await mountedServer({
      adapters: [{ adapterId: adapter.id, capability: CHANNEL, routes: adapter.routes ?? [] }],
      resolveBinding: async (routeId) => (routeId === id ? { scopeId: 'studio', adapterId: adapter.id } : undefined),
      resolve: (scopeId, capability) => {
        lookups += 1;
        return resolver.get(scopeId, capability);
      },
    });
    const url = `${server.url}/hooks/${id}/voice`;
    const post = () => send(url, { method: 'POST', body: 'a=1' });

    // Nothing is resolved when the server starts: the first request creates the instance.
    expect(created).toHaveLength(0);
    expect((await post()).body).toBe('handled by studio #1');
    expect((await post()).body).toBe('handled by studio #1');
    expect(created).toHaveLength(1);
    expect(lookups).toBe(2);

    // A settings revision swaps the instance: the very next request is handled by the new one.
    choice = { adapterId: 'channel.fake', settings: {}, revision: 2 };
    expect((await post()).body).toBe('handled by studio #2');
    expect(created).toHaveLength(2);
    expect(created[0]?.requests).toHaveLength(2);
    expect(created[1]?.requests).toHaveLength(1);
    await until(() => disposed.length === 1);
    expect(disposed).toEqual(['studio #1']);

    // The same holds for a socket: it reaches the instance of the moment it connects.
    choice = { adapterId: 'channel.fake', settings: {}, revision: 3 };
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws/${id}/relay`);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve());
      socket.addEventListener('error', () => reject(new Error('the socket did not open')));
    });
    socket.close();
    expect(created).toHaveLength(3);
    expect(created[2]?.sockets).toHaveLength(1);
    expect(created[1]?.sockets).toHaveLength(0);

    // Taking the adapter away refuses the next request; nothing kept from before answers it.
    choice = null;
    expect((await post()).status).toBe(404);
    await resolver.dispose();
    expect((await post()).status).toBe(404);
    expect(created).toHaveLength(3);
  });
});
