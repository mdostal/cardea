import { describe, expect, it } from 'vitest';
import { createEventBus, withEvents } from '../../src/events/index.js';
import {
  CHANNEL,
  fakeClock,
  partyTurn,
  recordScenario,
  runTurn,
  SCENARIOS,
  SCOPE_ID,
} from '../support/record-events.js';
import { createStubHost } from '../support/stub-host.js';

const noFit = SCENARIOS.find((s) => s.name === 'no-fit-message');

describe('host decorator', () => {
  it('a conversation yields the ordered event sequence', async () => {
    if (!noFit) throw new Error('scenario missing');
    const events = await recordScenario({ ...noFit, runtime: [] });
    expect(events.map((e) => e.type)).toEqual([
      'session.started',
      'turn.heard',
      'reply.spoken',
      'turn.heard',
      'reply.spoken',
      'turn.heard',
      'reply.spoken',
      'action.decided',
      'message.taken',
      'usage.recorded',
      'session.ended',
    ]);
    for (let i = 1; i < events.length; i++) expect(events[i]?.seq).toBeGreaterThan(events[i - 1]?.seq ?? 0);
    expect(new Set(events.map((e) => e.sessionId)).size).toBe(1);
    const decided = events.find((e) => e.type === 'action.decided');
    expect(decided?.data).toMatchObject({ action: 'take_message', cause: 'decision' });
    const ended = events.at(-1);
    expect(ended?.data).toMatchObject({ outcome: 'message_taken', messageId: 'msg-0001', why: 'no_fit', turns: 3 });
  });

  it('passes replies through unchanged and reports a guard verdict once per change', async () => {
    const clock = fakeClock();
    const bus = createEventBus({ clock });
    const seen: string[] = [];
    bus.subscribe({ scopeId: SCOPE_ID }, (e) => {
      seen.push(e.type);
    });
    const stub = createStubHost({ replies: ['one'], tick: { verdict: 'end', reason: 'limit_silence' } });
    const plain = await (await createStubHost({ replies: ['one'] }).begin(init())).handler;
    const host = withEvents(stub, bus, { scopeId: SCOPE_ID, channel: CHANNEL, clock });
    const conversation = await host.begin(init());
    const decorated = await runTurn(conversation.handler, partyTurn(conversation.sessionId, 'hi'));
    const undecorated = await runTurn(plain, partyTurn('stub-1', 'hi'));
    expect(decorated).toEqual(undecorated);
    expect(conversation.tick()).toEqual({ verdict: 'end', reason: 'limit_silence' });
    conversation.tick();
    expect(seen.filter((t) => t === 'guard.verdict')).toHaveLength(1);
    await conversation.finish({ by: 'caller_hung_up' });
    await conversation.finish({ by: 'caller_hung_up' });
    expect(seen.filter((t) => t === 'session.ended')).toHaveLength(1);
    expect(bus.session(conversation.sessionId)).toBeUndefined();
  });
});

function init() {
  return {
    channelSessionRef: 'call-1',
    contact: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' as const },
  };
}
