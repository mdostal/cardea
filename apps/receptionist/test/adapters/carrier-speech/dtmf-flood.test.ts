// S1.64: key presses past `maxDtmfPerMinute` end the session with the limit
// line, once, and leave no state behind.
import { defaultLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { DTMF_LIMIT_LINE } from '../../../src/adapters/voice-runtime/carrier-speech/session.js';
import { settle } from '../../support/fake-relay.js';
import { scriptedModel } from '../../support/scripted-conversation.js';
import { rig } from './helpers.js';

describe('carrier speech dtmf limit', () => {
  it('dtmf flood is rate limited', async () => {
    const limit = defaultLimits.maxDtmfPerMinute;
    const { call, runtime, time } = rig();
    const { relay, conversation, events, session, sessionId } = await call(scriptedModel(['Got it.']));

    // A full minute's worth, then a minute later another: the window slides, nothing ends.
    for (let i = 0; i < limit; i++) relay.press(String(i % 10));
    await settle(limit * 4);
    time.elapse(60_001);
    for (let i = 0; i < limit; i++) relay.press('#');
    await settle(limit * 4);
    expect(relay.isOpen()).toBe(true);
    expect(conversation.turns).toHaveLength(limit * 2);
    expect(relay.spoken()).toHaveLength(limit * 2);

    // One more inside the same minute trips the limit.
    relay.press('*');
    relay.press('*');
    await settle(10);
    const end = await session?.done;
    expect(end).toEqual({ by: 'engine', reasonCode: 'limit_dtmf', handoff: { v: 1, kind: 'end' } });
    expect(relay.sent.slice(-2)).toEqual([
      { type: 'text', token: DTMF_LIMIT_LINE, last: true },
      { type: 'end', handoffData: JSON.stringify({ v: 1, kind: 'end' }) },
    ]);
    expect(relay.sent.filter((m) => m.type === 'end')).toHaveLength(1);
    expect(relay.closeCode).toBe(1000);
    expect(events).toEqual([
      { type: 'speech', speaker: 'none' },
      { type: 'ended', by: 'engine' },
    ]);

    // No state corrupted: the tripping presses never became turns, the session is gone and its timer cleared.
    expect(conversation.turns).toHaveLength(limit * 2);
    expect(conversation.turns.every((turn) => turn.parts.every((part) => part.origin === 'party'))).toBe(true);
    expect(runtime.session(sessionId)).toBeUndefined();
    expect(time.activeTimers()).toBe(0);
    await runtime.dispose();
  });

  it('a lower configured limit applies', async () => {
    const { call } = rig({ maxDtmfPerMinute: 3 });
    const { relay, session } = await call(scriptedModel(['Got it.']));
    for (let i = 0; i < 4; i++) relay.press('1');
    await settle(20);
    expect((await session?.done)?.reasonCode).toBe('limit_dtmf');
    expect(relay.spoken().at(-1)).toBe(DTMF_LIMIT_LINE);
  });
});
