// S1.61: the documented ConversationRelay messages parse; anything else is
// dropped without throwing.
import { describe, expect, it } from 'vitest';
import {
  decodeInbound,
  endMessage,
  MAX_INBOUND_BYTES,
  textMessage,
} from '../../../src/adapters/voice-runtime/carrier-speech/codec.js';
import { settle } from '../../support/fake-relay.js';
import { scriptedModel } from '../../support/scripted-conversation.js';
import { rig } from './helpers.js';

const documented = {
  setup: {
    type: 'setup',
    sessionId: 'VX00000000000000000000000000000001',
    accountSid: 'AC00000000000000000000000000000001',
    callSid: 'CA00000000000000000000000000000001',
    from: '+15555550101',
    to: '+15555550100',
    forwardedFrom: '+15555550102',
    callerName: '',
    direction: 'inbound',
    callType: 'PSTN',
    callStatus: 'RINGING',
    parentCallSid: '',
    customParameters: { receptionist: 'front-desk' },
  },
  prompt: { type: 'prompt', voicePrompt: 'I would like to book a time.', lang: 'en-US', last: true },
  dtmf: { type: 'dtmf', digit: '1' },
  interrupt: { type: 'interrupt', utteranceUntilInterrupt: 'Hello, this is', durationUntilInterruptMs: 940 },
  error: { type: 'error', description: 'Invalid message received' },
} as const;

describe('carrier speech codec', () => {
  it('documented messages parse; others are dropped safely', async () => {
    for (const [type, message] of Object.entries(documented)) {
      const decoded = decodeInbound(JSON.stringify(message));
      expect(decoded, type).toMatchObject({ ok: true, message: { type } });
    }
    expect(decodeInbound(JSON.stringify(documented.prompt))).toEqual({ ok: true, message: documented.prompt });

    // An unknown type is ignored and its type is logged.
    expect(decodeInbound(JSON.stringify({ type: 'transcript_v9', text: 'x' }))).toEqual({
      ok: false,
      reason: 'unknown_type',
      messageType: 'transcript_v9',
    });
    const { call, warnings } = rig();
    const { relay, conversation } = await call(scriptedModel(['Hello.']));
    relay.raw(JSON.stringify({ type: 'transcript_v9', text: 'x' }));
    relay.raw('{"type":"prompt","voicePrompt":');
    relay.raw(JSON.stringify({ type: 'prompt', voicePrompt: 'x'.repeat(5 * 1024), last: true }));
    await settle();
    expect(warnings).toEqual([
      { fields: { messageType: 'transcript_v9' }, msg: 'relay message ignored' },
      { fields: { reason: 'malformed' }, msg: 'relay message rejected' },
      { fields: { reason: 'too_large' }, msg: 'relay message rejected' },
    ]);
    expect(conversation.turns).toHaveLength(0);
    expect(relay.sent).toEqual([]);

    // Malformed JSON and a 5 kB message are rejected without throwing.
    const rejects = [
      '{not json',
      '',
      'null',
      '[]',
      '"prompt"',
      JSON.stringify({ voicePrompt: 'no type' }),
      JSON.stringify({ type: 'prompt', voicePrompt: 42, last: true }),
      JSON.stringify({ type: 'dtmf', digit: '12' }),
      JSON.stringify({ type: 'prompt', voicePrompt: 'x'.repeat(5 * 1024), last: true }),
    ];
    for (const text of rejects) {
      expect(() => decodeInbound(text), text.slice(0, 40)).not.toThrow();
      expect(decodeInbound(text).ok, text.slice(0, 40)).toBe(false);
    }
    expect(decodeInbound('x'.repeat(MAX_INBOUND_BYTES + 1))).toEqual({ ok: false, reason: 'too_large' });
  });

  it('outbound messages have the documented shape', () => {
    expect(JSON.parse(textMessage('Hello.', { last: true }))).toEqual({ type: 'text', token: 'Hello.', last: true });
    expect(JSON.parse(textMessage('Hi', { last: false, interruptible: false }))).toEqual({
      type: 'text',
      token: 'Hi',
      last: false,
      interruptible: false,
    });
    const end = JSON.parse(endMessage({ v: 1, kind: 'forward', targetId: 'op-1' }));
    expect(end).toEqual({ type: 'end', handoffData: JSON.stringify({ v: 1, kind: 'forward', targetId: 'op-1' }) });
    expect(() => endMessage({ v: 1, kind: 'forward', targetId: '+15555550100' })).toThrow();
  });
});
