// S1.94: the relay WebSocket's handshake is signed like a webhook. A valid one reaches the runtime;
// an invalid one is closed before a single message is read.
import { describe, expect, it, vi } from 'vitest';
import type { PublicSocket } from '../../../src/contracts/index.js';
import { eventually, OTHER_AUTH_TOKEN, TEST_PUBLIC_URL, TEST_ROUTE_ID } from '../../support/fake-carrier.js';
import { settle } from '../../support/fake-relay.js';
import { createStubHost } from '../../support/stub-host.js';
import { phoneRig } from './helpers.js';

const RELAY_PATH = `/ws/${TEST_ROUTE_ID}/relay`;

/** A socket that records whether anything tried to read it. */
function spySocket() {
  let open = true;
  const socket = {
    onMessage: vi.fn(),
    onClose: vi.fn(),
    send: vi.fn(),
    close: vi.fn((_code: number) => {
      open = false;
    }),
    isOpen: () => open,
  };
  return socket satisfies PublicSocket;
}

describe('phone channel relay handshake (S1.94)', () => {
  it('invalid handshake is closed', async () => {
    const host = createStubHost({ replies: ['Thanks, go on.'] });
    const { channel, carrier } = phoneRig({ host });
    const relay = channel.routeHandlers.ws?.relay;
    if (!relay) throw new Error('no relay handler');
    const call = await carrier.call();
    const wss = `wss://cardea.example.com${RELAY_PATH}`;

    const attempts: Record<string, Record<string, string>> = {
      'no signature': {},
      'another token': { 'x-twilio-signature': carrier.sign(wss, {}, OTHER_AUTH_TOKEN) },
      'a webhook signature': { 'x-twilio-signature': carrier.sign(carrier.hookUrl('voice'), {}) },
      'another path': { 'x-twilio-signature': carrier.sign(`${wss}x`, {}) },
    };
    for (const [name, headers] of Object.entries(attempts)) {
      const socket = spySocket();
      relay(socket, {
        method: 'GET',
        routeId: TEST_ROUTE_ID,
        pathSuffix: 'relay',
        path: RELAY_PATH,
        query: '',
        headers,
      });
      await settle();
      expect(socket.close, name).toHaveBeenCalledWith(1008);
      // Closed before any message is read: nothing ever asked the socket for its messages.
      expect(socket.onMessage, name).not.toHaveBeenCalled();
      expect(socket.send, name).not.toHaveBeenCalled();
    }
    expect(host.sessions).toHaveLength(0);

    // The fake carrier's unsigned socket carries a setup for a real call: still nothing starts.
    const unsigned = await call.connect({ signature: null });
    expect(unsigned.closeCode).toBe(1008);
    expect(unsigned.sent).toEqual([]);
    expect(host.sessions).toHaveLength(0);

    // The valid handshake reaches the runtime: one conversation, and the caller's turn is answered.
    const signed = await call.connect();
    expect(signed.isOpen()).toBe(true);
    expect(host.sessions).toHaveLength(1);
    expect(host.sessions[0]?.init).toMatchObject({ channelSessionRef: call.callSid, mode: 'screen' });
    await call.say('Hello there.');
    expect(signed.spoken()).toEqual(['Thanks, go on.']);
    expect(host.sessions[0]?.turns).toEqual(['Hello there.']);
  });

  it('accepts the https form of the relay address too', async () => {
    const host = createStubHost({ replies: ['Hello.'] });
    const { channel, carrier } = phoneRig({ host });
    const call = await carrier.call();
    const relay = await carrier.openRelay(`${TEST_PUBLIC_URL}${RELAY_PATH}`);
    relay.raw(JSON.stringify({ type: 'setup', sessionId: 's-1', callSid: call.callSid }));
    await eventually(() => host.sessions.length === 1);
    expect(relay.isOpen()).toBe(true);
    expect(channel.activeCalls()).toBe(1);
  });

  it('a signed socket that names no waiting call is closed', async () => {
    const host = createStubHost({ replies: ['Hello.'] });
    const { carrier, time } = phoneRig({ host });
    const call = await carrier.call();
    const wss = `wss://cardea.example.com${RELAY_PATH}`;

    const stranger = await carrier.openRelay(wss);
    stranger.raw(JSON.stringify({ type: 'setup', sessionId: 's-1', callSid: 'call-fixture-unknown' }));
    await settle();
    expect(stranger.closeCode).toBe(1008);

    const notSetup = await carrier.openRelay(wss);
    notSetup.say('Hello?');
    await settle();
    expect(notSetup.closeCode).toBe(1008);

    // A socket that never sends its setup is closed by the sweep.
    const silent = await carrier.openRelay(wss);
    time.elapse(31_000);
    await settle();
    expect(silent.closeCode).toBe(1008);

    // One call, one relay: a second socket for a call that is already talking is refused.
    const first = await carrier.call();
    await first.connect();
    const second = await carrier.openRelay(wss);
    second.raw(JSON.stringify({ type: 'setup', sessionId: 's-2', callSid: first.callSid }));
    await settle();
    expect(second.closeCode).toBe(1008);
    expect(host.sessions).toHaveLength(1);
    expect(call.callSid).not.toBe(first.callSid);
  });
});
