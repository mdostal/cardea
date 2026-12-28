import { describe, expect, it } from 'vitest';
import { PUBLIC_LIMITS, PUBLIC_NOT_FOUND_BODY } from '../../src/http/public.js';
import { newRouteId } from '../../src/public/route-id.js';
import { onCleanup } from '../store/fixtures.js';
import { fakeInstance, handshake, memoryBindings, mountedServer, until } from './support.js';

/** A client socket that records what it receives and is closed after the test. */
function client(url: string): {
  socket: WebSocket;
  received: string[];
  opened: Promise<void>;
  closed: Promise<number>;
} {
  const socket = new WebSocket(url);
  const received: string[] = [];
  socket.addEventListener('message', (event) => received.push(String(event.data)));
  const opened = new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve());
    socket.addEventListener('error', () => reject(new Error('the socket did not open')));
  });
  opened.catch(() => {});
  const closed = new Promise<number>((resolve) => socket.addEventListener('close', (event) => resolve(event.code)));
  onCleanup(() => socket.close());
  return { socket, received, opened, closed };
}

describe('S1.73 websocket upgrade', () => {
  it('bound ws route delivers messages', async () => {
    const studioId = newRouteId();
    const annexId = newRouteId();
    const studio = fakeInstance('studio');
    const annex = fakeInstance('annex');
    const server = await mountedServer(
      memoryBindings({
        [studioId]: { scopeId: 'studio', instance: studio },
        [annexId]: { scopeId: 'annex', instance: annex },
      }),
    );
    const base = `ws://127.0.0.1:${server.port}`;

    const caller = client(`${base}/ws/${studioId}/relay?session=one`);
    await caller.opened;
    const sent = Array.from({ length: 50 }, (_, n) => `message ${n} café`);
    for (const text of sent) caller.socket.send(text);
    await until(() => caller.received.length === sent.length);

    // The bound receptionist's handler got the socket, the request and every message, in order.
    expect(studio.sockets).toHaveLength(1);
    expect(studio.messages).toEqual(sent);
    expect(caller.received).toEqual(sent.map((text) => `studio:${text}`));
    expect(studio.requests[0]).toMatchObject({
      method: 'GET',
      routeId: studioId,
      pathSuffix: 'relay',
      path: `/ws/${studioId}/relay`,
      query: 'session=one',
    });
    expect(studio.sockets[0]?.isOpen()).toBe(true);
    expect(annex.sockets).toHaveLength(0);
    expect(annex.messages).toEqual([]);

    // The handler can close the socket with a code, and is told when the caller leaves.
    let left = false;
    studio.sockets[0]?.onClose(() => {
      left = true;
    });
    studio.sockets[0]?.close(1013);
    expect(await caller.closed).toBe(1013);
    await until(() => left);
    expect(studio.sockets[0]?.isOpen()).toBe(false);
    expect(server.faults).toEqual([]);
  });

  it('messages sent before the handler reads are kept in order, and a binary frame closes the socket', async () => {
    const id = newRouteId();
    const got: string[] = [];
    let read: (() => void) | undefined;
    const instance = fakeInstance('studio', {
      ws: {
        relay: (socket) => {
          read = () => socket.onMessage((text) => got.push(text));
        },
      },
    });
    const server = await mountedServer(memoryBindings({ [id]: { scopeId: 'studio', instance } }));
    const caller = client(`ws://127.0.0.1:${server.port}/ws/${id}/relay`);
    await caller.opened;
    for (const text of ['one', 'two', 'three']) caller.socket.send(text);
    await until(() => read !== undefined);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(got).toEqual([]);
    read?.();
    caller.socket.send('four');
    await until(() => got.length === 4);
    expect(got).toEqual(['one', 'two', 'three', 'four']);

    caller.socket.send(new Uint8Array([1, 2, 3]));
    expect(await caller.closed).toBe(1003);
    expect(got).toHaveLength(4);
  });

  it('a handler that takes binary frames gets them in order with text, and can send them', async () => {
    const id = newRouteId();
    const got: string[] = [];
    let read: (() => void) | undefined;
    const instance = fakeInstance('studio', {
      ws: {
        relay: (socket) => {
          read = () => {
            socket.onBinary?.((data) => {
              got.push(`bin:${[...data].join(',')}`);
              socket.sendBinary?.(Buffer.from([9, 8]));
            });
            socket.onMessage((text) => got.push(text));
          };
        },
      },
    });
    const server = await mountedServer(memoryBindings({ [id]: { scopeId: 'studio', instance } }));
    const caller = client(`ws://127.0.0.1:${server.port}/ws/${id}/relay`);
    caller.socket.binaryType = 'arraybuffer';
    const binary: number[][] = [];
    caller.socket.addEventListener('message', (event) => {
      if (event.data instanceof ArrayBuffer) binary.push([...new Uint8Array(event.data)]);
    });
    await caller.opened;
    caller.socket.send('one');
    caller.socket.send(new Uint8Array([1, 2]));
    caller.socket.send('two');
    await until(() => read !== undefined);
    read?.();
    caller.socket.send(new Uint8Array([3]));
    await until(() => got.length === 4);
    expect(got).toEqual(['one', 'bin:1,2', 'two', 'bin:3']);
    await until(() => binary.length === 2);
    expect(binary).toEqual([
      [9, 8],
      [9, 8],
    ]);
    expect(caller.socket.readyState).toBe(WebSocket.OPEN);
  });

  it('a frame over the limit closes the socket and never reaches the handler', async () => {
    const id = newRouteId();
    const instance = fakeInstance('studio');
    const server = await mountedServer(memoryBindings({ [id]: { scopeId: 'studio', instance } }));
    const caller = client(`ws://127.0.0.1:${server.port}/ws/${id}/relay`);
    await caller.opened;
    caller.socket.send('x'.repeat(PUBLIC_LIMITS.bodyBytes + 1));
    await caller.closed;
    expect(instance.messages).toEqual([]);
  });

  it('unbound upgrade is refused', async () => {
    const id = newRouteId();
    const instance = fakeInstance('studio');
    const server = await mountedServer(memoryBindings({ [id]: { scopeId: 'studio', instance } }));

    // The bound ws route upgrades.
    expect(await handshake(`${server.url}/ws/${id}/relay`)).toMatchObject({ upgraded: true, status: 101 });
    await until(() => instance.sockets.length === 1);

    const refused: [string, string][] = [
      ['an unbound id', `/ws/${newRouteId()}/relay`],
      ['a malformed id', `/ws/${id.slice(0, 25)}/relay`],
      ['a slug', '/ws/studio/relay'],
      ['an http template under the ws prefix', `/ws/${id}/status`],
      ['a GET http template', `/hooks/${id}/status`],
      ['a ws template under the http prefix', `/hooks/${id}/relay`],
      ['a suffix the adapter did not declare', `/ws/${id}/media`],
      ['the ping route', '/_cardea/ping'],
      ['an unknown path', '/socket'],
      ['a path one segment long', `/ws/${id}/relay/extra`],
    ];
    for (const [what, path] of refused) {
      expect(await handshake(`${server.url}${path}`), what).toEqual({
        upgraded: false,
        status: 404,
        body: PUBLIC_NOT_FOUND_BODY,
      });
    }
    // No refused upgrade reached a handler; the http template got no request either.
    expect(instance.sockets).toHaveLength(1);
    expect(instance.requests).toHaveLength(1);

    // The WebSocket client sees a refused upgrade as a socket that never opens.
    const stranger = client(`ws://127.0.0.1:${server.port}/ws/${newRouteId()}/relay`);
    await expect(stranger.opened).rejects.toThrow('the socket did not open');
  });

  it('a handler that throws closes its socket and is reported', async () => {
    const id = newRouteId();
    const instance = fakeInstance('studio', {
      ws: {
        relay: (socket) => {
          socket.onMessage(() => {
            throw new Error('handler fault');
          });
        },
      },
    });
    const server = await mountedServer(memoryBindings({ [id]: { scopeId: 'studio', instance } }));
    const caller = client(`ws://127.0.0.1:${server.port}/ws/${id}/relay`);
    await caller.opened;
    caller.socket.send('hello');
    expect(await caller.closed).toBe(1011);
    expect(server.faults.map((fault) => fault.stage)).toEqual(['handler']);
  });
});
