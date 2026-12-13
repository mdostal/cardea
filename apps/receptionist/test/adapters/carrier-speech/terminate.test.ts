// S1.66: terminate is the kill path: text and end go out once, the socket
// closes, a second call does nothing and the first resolves within 500 ms.
import { TERMINATE_DEADLINE_MS } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { settle } from '../../support/fake-relay.js';
import type { FakeModel } from '../../support/scripted-conversation.js';
import { rig } from './helpers.js';

describe('carrier speech terminate', () => {
  it('terminate is idempotent and fast', async () => {
    // A model that never answers: terminate must not wait on it.
    const stuck: FakeModel = () => new Promise(() => {});
    const { call, runtime, time } = rig();
    const { relay, conversation, events, sessionId } = await call(stuck);
    relay.say('Hello?');
    await settle();
    expect(conversation.turns).toHaveLength(1);

    const started = time.clock.now();
    let firstAt: number | undefined;
    const first = runtime.terminate(sessionId, 'operator_kill', { speak: 'Sorry, I have to go. Goodbye.' }).then(() => {
      firstAt = time.clock.now();
    });
    const second = runtime.terminate(sessionId, 'operator_kill', { speak: 'Sorry, I have to go. Goodbye.' });
    await settle();
    time.elapse(TERMINATE_DEADLINE_MS);
    await Promise.all([first, second]);

    expect(firstAt).toBeDefined();
    expect((firstAt as number) - started).toBeLessThanOrEqual(TERMINATE_DEADLINE_MS);
    expect(relay.sent).toEqual([
      { type: 'text', token: 'Sorry, I have to go. Goodbye.', last: true },
      { type: 'end', handoffData: JSON.stringify({ v: 1, kind: 'end' }) },
    ]);
    expect(relay.isOpen()).toBe(false);
    expect(relay.closeCode).toBe(1000);
    expect(events).toEqual([{ type: 'ended', by: 'engine' }]);

    // A third call after the session is gone does nothing either.
    await runtime.terminate(sessionId, 'operator_kill', { speak: 'Again.' });
    expect(relay.sent).toHaveLength(2);
    expect(time.activeTimers()).toBe(0);
  });

  it('terminate without a line sends only end', async () => {
    const { call, runtime } = rig();
    const { relay, sessionId } = await call(() => ({ say: 'Hello.' }));
    await runtime.terminate(sessionId, 'shutdown');
    expect(relay.sent).toEqual([{ type: 'end', handoffData: JSON.stringify({ v: 1, kind: 'end' }) }]);
  });
});
