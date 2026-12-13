// S1.100 (catalogue case 36): one receptionist takes at most `maxConcurrentCalls` calls at once. The
// next caller hears busy, no conversation is created for it, and the calls in progress carry on.
import { describe, expect, it } from 'vitest';
import { eventually } from '../../support/fake-carrier.js';
import { createStubHost } from '../../support/stub-host.js';
import { phoneRig } from './helpers.js';

describe('phone channel concurrency (S1.100)', () => {
  it('excess calls get busy', async () => {
    const host = createStubHost({ replies: ['One moment.', 'Go on.'] });
    const { channel, carrier } = phoneRig({ host, settings: { maxConcurrentCalls: 3 } });

    // Four calls arrive at once.
    const calls = await Promise.all([carrier.call(), carrier.call(), carrier.call(), carrier.call()]);
    const busy = calls.filter((call) => call.busy);
    const taken = calls.filter((call) => !call.busy);
    expect(busy).toHaveLength(1);
    expect(taken).toHaveLength(3);
    expect(busy[0]?.answer.twiml?.children.map((c) => c.name)).toEqual(['Reject']);
    expect(busy[0]?.relayNode).toBeUndefined();
    expect(channel.activeCalls()).toBe(3);

    // No session for the refused call; the three taken ones talk.
    for (const call of taken) await call.connect();
    await eventually(() => host.sessions.length === 3);
    for (const call of taken) await call.say('Hello.');
    for (const call of taken) expect(call.relay?.spoken()).toEqual(['One moment.']);
    expect(host.sessions.map((s) => s.init.channelSessionRef).sort()).toEqual(taken.map((c) => c.callSid).sort());

    // A fifth call while three are up is busy too, and the three still continue.
    expect((await carrier.call()).busy).toBe(true);
    for (const call of taken) await call.say('Still here.');
    for (const call of taken) expect(call.relay?.spoken()).toEqual(['One moment.', 'Go on.']);
    expect(host.sessions).toHaveLength(3);

    // When one ends, the next caller is taken.
    await taken[0]?.hangUp();
    expect(channel.activeCalls()).toBe(2);
    expect((await carrier.call()).busy).toBe(false);
    expect(channel.activeCalls()).toBe(3);
  });

  it('the cap is each receptionist’s own', async () => {
    const one = phoneRig({ host: createStubHost({ replies: [] }), settings: { maxConcurrentCalls: 1 } });
    const other = phoneRig({ host: createStubHost({ replies: [] }), settings: { maxConcurrentCalls: 1 } });
    expect((await one.carrier.call()).busy).toBe(false);
    expect((await one.carrier.call()).busy).toBe(true);
    expect((await other.carrier.call()).busy).toBe(false);
  });
});
