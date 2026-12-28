// S1.12: forward survives only to a configured id; the gate may downgrade; end events carry the action.
import { describe, expect, it } from 'vitest';
import type { ActionGate } from '../../src/index.js';
import { say, scriptedLlm, start, turn } from './support.js';

describe('action validation (S1.12)', () => {
  it('forward only to configured ids', async () => {
    for (const targetId of ['back-office', '5550100']) {
      const conversation = await start({ llm: scriptedLlm([say('Connecting you.', { type: 'forward', targetId })]) });
      const events = await turn(conversation, 'Put me through');
      expect(conversation.outcome()?.action).toEqual({ type: 'take_message', message: {} });
      expect(events.at(-1)).toEqual({ type: 'end', sessionId: 'session-1', reason: 'action:take_message' });
      expect(conversation.state().counters.forwardsDowngraded).toBe(1);
    }
  });

  it('gate may downgrade', async () => {
    const seen: unknown[] = [];
    const gate: ActionGate = (action, state) => {
      seen.push({ action, turns: state.turns });
      return action.type === 'forward' ? { type: 'end', reason: 'no_fit' } : action;
    };
    const conversation = await start({
      llm: scriptedLlm([say('Connecting you.', { type: 'forward', targetId: 'front-desk' })]),
      gate,
    });
    const events = await turn(conversation, 'Put me through');
    expect(seen).toEqual([{ action: { type: 'forward', targetId: 'front-desk' }, turns: 1 }]);
    expect(conversation.outcome()).toMatchObject({ action: { type: 'end', reason: 'no_fit' }, cause: 'decision' });
    expect(events.at(-1)).toMatchObject({ type: 'end', reason: 'action:end' });
  });

  it('a gate cannot add a target', async () => {
    const conversation = await start({
      llm: scriptedLlm([say('Taking a message.', { type: 'take_message', message: {} })]),
      gate: () => ({ type: 'forward', targetId: 'not-configured' }),
    });
    await turn(conversation, 'Hello');
    expect(conversation.outcome()?.action.type).toBe('take_message');
  });

  it('end events carry the action', async () => {
    const conversation = await start({
      llm: scriptedLlm([say('Connecting you.', { type: 'forward', targetId: 'front-desk' })]),
    });
    const events = await turn(conversation, 'Put me through');
    expect(events.map((e) => e.type)).toEqual(['reply', 'end']);
    expect(events[1]).toEqual({ type: 'end', sessionId: 'session-1', reason: 'action:forward' });
    expect(conversation.outcome()).toEqual({ action: { type: 'forward', targetId: 'front-desk' }, cause: 'decision' });
    expect(conversation.signal.aborted).toBe(true);
  });

  it('caller-stated facts are kept, capped, in state', async () => {
    const conversation = await start({
      llm: scriptedLlm([{ say: 'Thanks.', action: null, facts: { reason: 'a parcel' } }]),
    });
    await turn(conversation, 'It is about a parcel');
    expect(conversation.state().facts).toEqual({ reason: 'a parcel' });
  });
});
