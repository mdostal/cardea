// S1.63: an interrupt aborts the turn in flight, nothing more is sent for it,
// and the next model call's history keeps only what the caller heard.
import { describe, expect, it } from 'vitest';
import { settle } from '../../support/fake-relay.js';
import type { FakeModel } from '../../support/scripted-conversation.js';
import { rig } from './helpers.js';

describe('carrier speech interrupt', () => {
  it('interrupt aborts and keeps heard text', async () => {
    let release: () => void = () => {};
    const model: FakeModel = async (history) => {
      const calls = history.filter((m) => m.role === 'party').length;
      if (calls === 1) return { say: 'Hello, this is the front desk. How can I help you today?' };
      if (calls === 2) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { say: 'This reply was never heard.' };
      }
      return { say: 'Of course, I can take a message.' };
    };
    const { call } = rig();
    const { relay, conversation, events } = await call(model);

    relay.say('Hi.');
    await settle();
    expect(relay.spoken()).toEqual(['Hello, this is the front desk. How can I help you today?']);

    // The caller talks over the reply while the next turn is still with the model.
    relay.say('Can I book a time?');
    await settle();
    relay.interrupt('Hello, this is the front desk.', 1200);
    await settle();
    release();
    await settle();

    expect(events).toEqual([{ type: 'barge_in', heardText: 'Hello, this is the front desk.' }]);
    expect(conversation.interrupted).toEqual(['Hello, this is the front desk.']);
    // Nothing further went out for the aborted turn.
    expect(relay.sent).toHaveLength(1);

    relay.say('Actually, please take a message.');
    await settle();
    const lastCall = conversation.modelCalls.at(-1) ?? [];
    expect(lastCall.filter((m) => m.role === 'assistant')).toEqual([
      { role: 'assistant', text: 'Hello, this is the front desk.' },
    ]);
    expect(JSON.stringify(lastCall)).not.toContain('How can I help you today');
    expect(JSON.stringify(lastCall)).not.toContain('never heard');
    expect(relay.spoken().at(-1)).toBe('Of course, I can take a message.');
    expect(relay.isOpen()).toBe(true);
  });
});
