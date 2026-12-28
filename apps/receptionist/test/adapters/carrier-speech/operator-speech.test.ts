// ui-takeover-ops, the speech check: the carrier-speech runtime speaks an operator's line outside any
// model turn. The relay protocol takes a `text` message from the app at any time (the same frame a
// reply uses), so a line goes out as one `text` frame with `last: true`, with no prompt before it and
// no model call. A model reply still in flight does not hold it back.
import { describe, expect, it } from 'vitest';
import { CARRIER_SPEECH_CAPABILITIES } from '../../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import { settle } from '../../support/fake-relay.js';
import { scriptedModel } from '../../support/scripted-conversation.js';
import { rig } from './helpers.js';

describe('carrier speech: operator speech outside a turn', () => {
  it('sends one text frame, last, with no prompt and no model call', async () => {
    expect(CARRIER_SPEECH_CAPABILITIES.operatorSpeech).toBe(true);
    const { call, runtime } = rig();
    const { sessionId, relay, conversation } = await call(scriptedModel(['Hello.']));
    const before = relay.sent.length;
    await runtime.speak?.(sessionId, 'One moment, I am checking for you.');
    expect(relay.sent.slice(before)).toEqual([
      expect.objectContaining({ type: 'text', token: 'One moment, I am checking for you.', last: true }),
    ]);
    expect(conversation.turns).toHaveLength(0);
  });

  it('is not held back by a model reply in flight', async () => {
    const { call, runtime } = rig();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { sessionId, relay } = await call(async () => {
      await gate;
      return { say: 'Model reply.' };
    });
    relay.say('Hello?');
    await settle();
    await runtime.speak?.(sessionId, 'Operator line.');
    expect(relay.spoken()).toEqual(['Operator line.']);
    release();
    await settle();
    expect(relay.spoken()).toEqual(['Operator line.', 'Model reply.']);
  });

  it('refuses an unknown or ended session', async () => {
    const { call, runtime } = rig();
    const { sessionId, relay } = await call(scriptedModel(['Hello.']));
    await expect(runtime.speak?.('call-unknown', 'Hello')).rejects.toThrow(/no live session/);
    relay.hangUp();
    await settle();
    await expect(runtime.speak?.(sessionId, 'Too late')).rejects.toThrow();
    await expect(runtime.handOff(sessionId, 'studio-desk')).rejects.toThrow();
  });

  it('a handoff speaks its line, names the target by id and ends the session', async () => {
    const { call, runtime } = rig();
    const { sessionId, relay, events } = await call(scriptedModel(['Hello.']));
    await runtime.handOff(sessionId, 'studio-desk', { speak: 'I will put you through.' });
    await settle();
    expect(relay.spoken()).toEqual(['I will put you through.']);
    expect(relay.handoff()).toEqual({ v: 1, kind: 'forward', targetId: 'studio-desk' });
    expect(relay.isOpen()).toBe(false);
    expect(events.length).toBeGreaterThan(0);
  });
});
