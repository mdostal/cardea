// S1.65: when the engine ends the conversation, the closing line goes out
// before `end`, and the handoff data holds the kind and a target id only.
import type { ConversationOutcome } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { NEVER_SILENT_LINES } from '../../../src/contracts/index.js';
import { FAKE_CALLER, FAKE_NUMBER } from '../../support/fake-relay.js';
import { scriptedModel } from '../../support/scripted-conversation.js';
import { rig } from './helpers.js';

const cases: Array<{ name: string; outcome: ConversationOutcome; closing: string; handoff: object }> = [
  {
    name: 'forward',
    outcome: { action: { type: 'forward', targetId: 'operator-1' }, cause: 'decision' },
    closing: 'Let me put you through.',
    handoff: { v: 1, kind: 'forward', targetId: 'operator-1' },
  },
  {
    name: 'take_message',
    outcome: {
      action: { type: 'take_message', message: { callerName: 'A caller', callbackNumber: '+15555550101' } },
      cause: 'decision',
    },
    closing: 'I have passed your message on.',
    handoff: { v: 1, kind: 'message' },
  },
  {
    name: 'end',
    outcome: { action: { type: 'end', reason: 'completed' }, cause: 'decision' },
    closing: 'Thanks for calling. Goodbye.',
    handoff: { v: 1, kind: 'end' },
  },
  {
    name: 'forward to a number, refused as an id',
    outcome: { action: { type: 'forward', targetId: '+15555550102' }, cause: 'decision' },
    closing: 'I will take a message instead.',
    handoff: { v: 1, kind: 'message' },
  },
];

describe('carrier speech handoff', () => {
  it('handoff data carries ids only', async () => {
    for (const c of cases) {
      const { call } = rig();
      const { relay, session, events } = await call(scriptedModel([c.closing], c.outcome));
      relay.say('Can I speak to someone?');
      const end = await session?.done;

      expect(relay.sent, c.name).toEqual([
        { type: 'text', token: c.closing, last: true },
        { type: 'end', handoffData: JSON.stringify(c.handoff) },
      ]);
      expect(relay.handoff(), c.name).toEqual(c.handoff);
      expect(end, c.name).toMatchObject({ by: 'engine', handoff: c.handoff });
      expect(relay.closeCode, c.name).toBe(1000);
      expect(events, c.name).toEqual([{ type: 'ended', by: 'engine' }]);
      // Never a number in what goes back to the carrier.
      for (const text of [JSON.stringify(relay.sent), JSON.stringify(end)]) {
        expect(text).not.toMatch(/\+?\d{7,}/);
        expect(text).not.toContain(FAKE_CALLER);
        expect(text).not.toContain(FAKE_NUMBER);
      }
    }
  });

  it('an engine kill with no reply still sends end', async () => {
    const { call } = rig();
    const { relay, conversation, session } = await call(scriptedModel(['Hello.']));
    conversation.kill({
      action: { type: 'take_message', message: {} },
      cause: 'guard',
      verdict: { verdict: 'handoff', reason: 'limit_repeat' },
    });
    expect(await session?.done).toMatchObject({ by: 'engine', reasonCode: 'guard:take_message' });
    // Never without words (PANT-4143).
    expect(relay.sent).toEqual([
      { type: 'text', token: NEVER_SILENT_LINES.farewell, last: true },
      { type: 'end', handoffData: JSON.stringify({ v: 1, kind: 'message' }) },
    ]);
  });

  it('a monitor verdict on the tick ends the call', async () => {
    const { call, time } = rig();
    const { relay, conversation, session } = await call(scriptedModel(['Hello.']));
    time.elapse(1000);
    expect(relay.isOpen()).toBe(true);
    conversation.setTick({ verdict: 'end', reason: 'limit_silence' });
    time.elapse(1000);
    expect(await session?.done).toEqual({ by: 'engine', reasonCode: 'limit_silence', handoff: { v: 1, kind: 'end' } });
    expect(relay.handoff()).toEqual({ v: 1, kind: 'end' });
    expect(time.activeTimers()).toBe(0);
  });
});
