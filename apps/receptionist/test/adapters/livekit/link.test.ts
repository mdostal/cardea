// The loopback link between the agent worker and Cardea: a worker must open with the right key, and
// what it sends before Cardea has bound a handler (Cardea binds after starting the conversation) is
// held and delivered, not lost.
import { connect } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type CardeaLink,
  connectLink,
  createLinkServer,
  type LinkServer,
  speechChange,
  type WorkerMessage,
  WorkerMessageSchema,
} from '../../../src/adapters/voice-runtime/livekit/link.js';

const servers: LinkServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

function nextLink(): { server: Promise<LinkServer>; link: Promise<{ link: CardeaLink; room: string }> } {
  let resolveLink: (value: { link: CardeaLink; room: string }) => void = () => {};
  const link = new Promise<{ link: CardeaLink; room: string }>((resolve) => {
    resolveLink = resolve;
  });
  const server = createLinkServer({ onLink: (l, room) => resolveLink({ link: l, room }) }).then((s) => {
    servers.push(s);
    return s;
  });
  return { server, link };
}

describe('voice link', () => {
  it('holds messages sent before a handler is bound', async () => {
    const { server, link } = nextLink();
    const { port, key } = await server;
    const worker = await connectLink({ port, key, room: 'talk-example-0a1b2c3d' });
    worker.send({ t: 'turn', id: 0, text: 'Hello?' });
    const { link: cardea, room } = await link;
    expect(room).toBe('talk-example-0a1b2c3d');
    // The owner binds later, as the local glue does after `host.begin`.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const got: WorkerMessage[] = [];
    cardea.onMessage((message) => got.push(message));
    worker.send({ t: 'left' });
    await expect.poll(() => got).toEqual([{ t: 'turn', id: 0, text: 'Hello?' }, { t: 'left' }]);

    worker.close();
    await expect.poll(() => cardea.isOpen()).toBe(false);
    let closed = false;
    cardea.onClose(() => {
      closed = true;
    });
    await expect.poll(() => closed).toBe(true);
  });

  it('drops a connection with the wrong key', async () => {
    const { server } = nextLink();
    const { port } = await server;
    const socket = connect({ host: '127.0.0.1', port });
    socket.on('error', () => {});
    socket.write(`${JSON.stringify({ t: 'hello', key: 'not-the-key', room: 'talk-example-0a1b2c3d' })}\n`);
    await new Promise<void>((resolve) => socket.on('close', () => resolve()));
  });

  it('carries who is speaking, and drops a speaking message it does not know', async () => {
    const { server, link } = nextLink();
    const { port, key } = await server;
    const socket = connect({ host: '127.0.0.1', port });
    socket.on('error', () => {});
    const line = (value: unknown): void => void socket.write(`${JSON.stringify(value)}\n`);
    line({ t: 'hello', key, room: 'talk-example-0a1b2c3d' });
    const { link: cardea } = await link;
    const got: WorkerMessage[] = [];
    cardea.onMessage((message) => got.push(message));
    line({ t: 'speaking', who: 'agent', on: true });
    line({ t: 'speaking', who: 'operator', on: true }); // Not a side of this call.
    line({ t: 'speaking', who: 'caller', on: 'yes' });
    line({ t: 'speaking', who: 'caller', on: true, text: 'my old address was' }); // No words travel with it.
    line({ t: 'speaking', who: 'caller', on: false });
    await expect
      .poll(() => got)
      .toEqual([
        { t: 'speaking', who: 'agent', on: true },
        { t: 'speaking', who: 'caller', on: false },
      ]);
    socket.destroy();
  });
});

describe('speechChange', () => {
  it("turns the worker's state changes into speaking messages", () => {
    // The agent: idle -> thinking -> speaking -> listening.
    expect(speechChange('agent', 'listening', 'thinking')).toBeUndefined();
    expect(speechChange('agent', 'thinking', 'speaking')).toEqual({ t: 'speaking', who: 'agent', on: true });
    expect(speechChange('agent', 'speaking', 'listening')).toEqual({ t: 'speaking', who: 'agent', on: false });
    // The caller: listening -> speaking -> listening, or away after a long quiet.
    expect(speechChange('caller', 'listening', 'speaking')).toEqual({ t: 'speaking', who: 'caller', on: true });
    expect(speechChange('caller', 'speaking', 'away')).toEqual({ t: 'speaking', who: 'caller', on: false });
    expect(speechChange('caller', 'listening', 'away')).toBeUndefined();
    expect(speechChange('caller', 'speaking', 'speaking')).toBeUndefined();
    for (const who of ['agent', 'caller'] as const) {
      for (const [from, to] of [
        ['listening', 'speaking'],
        ['speaking', 'listening'],
      ] as const) {
        expect(WorkerMessageSchema.safeParse(speechChange(who, from, to)).success).toBe(true);
      }
    }
  });
});
