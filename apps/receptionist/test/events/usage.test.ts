// PANT-2889: every finished conversation publishes its usage facts (carrier and STT time, TTS
// characters, model tokens) per adapter, ahead of `session.ended`. Facts only, no prices (D8).
import { describe, expect, it } from 'vitest';
import type { LiveConversation } from '../../src/contracts/index.js';
import { type ConversationEvent, createEventBus, usageItems, withEvents } from '../../src/events/index.js';
import { CHANNEL, fakeClock, partyTurn, runTurn, SCOPE_ID } from '../support/record-events.js';
import { createStubHost } from '../support/stub-host.js';

const engine = { inputTokens: 120, outputTokens: 40, replyChars: 30, operatorChars: 12 };

describe('usageItems', () => {
  it('counts the carrier, the voice runtime and the model of a phone call', () => {
    expect(
      usageItems({
        channel: { id: 'channel.phone-twilio', kind: 'live' },
        runtimeId: 'voice.carrier-speech',
        modelId: 'model.anthropic',
        speechToSpeech: false,
        connectedMs: 61_234.4,
        engine,
        openingChars: 20,
      }),
    ).toEqual([
      { capability: 'carrier', adapterId: 'channel.phone-twilio', unit: 'ms', amount: 61_234 },
      { capability: 'stt', adapterId: 'voice.carrier-speech', unit: 'ms', amount: 61_234 },
      { capability: 'tts', adapterId: 'voice.carrier-speech', unit: 'chars', amount: 62 },
      { capability: 'model', adapterId: 'model.anthropic', unit: 'input_tokens', amount: 120 },
      { capability: 'model', adapterId: 'model.anthropic', unit: 'output_tokens', amount: 40 },
    ]);
  });

  it('has no separate speech on a speech-to-speech runtime, and no carrier or speech when typed', () => {
    const base = { runtimeId: 'voice.gemini-live', modelId: 'gemini-live', connectedMs: 5000, engine, openingChars: 9 };
    expect(
      usageItems({ ...base, channel: { id: 'channel.phone-plivo', kind: 'live' }, speechToSpeech: true }).map(
        (i) => i.capability,
      ),
    ).toEqual(['carrier', 'model', 'model']);
    expect(
      usageItems({ ...base, channel: { id: 'console', kind: 'message' }, speechToSpeech: false }).map(
        (i) => i.capability,
      ),
    ).toEqual(['model', 'model']);
  });

  it('never carries an id the event schema refuses, and no negative amount', () => {
    const items = usageItems({
      channel: { id: 'not an id!', kind: 'live' },
      speechToSpeech: false,
      connectedMs: -5,
      engine: { inputTokens: Number.NaN, outputTokens: -1, replyChars: 0, operatorChars: 0 },
      openingChars: 0,
    });
    expect(items).toEqual([
      { capability: 'model', adapterId: 'unknown', unit: 'input_tokens', amount: 0 },
      { capability: 'model', adapterId: 'unknown', unit: 'output_tokens', amount: 0 },
    ]);
  });
});

describe('the host decorator publishes usage', () => {
  async function setup(withUsage: boolean) {
    const clock = fakeClock();
    const bus = createEventBus({ clock });
    const seen: ConversationEvent[] = [];
    bus.subscribe({ scopeId: SCOPE_ID }, (e) => {
      seen.push(e);
    });
    const stub = createStubHost({ replies: ['one'] });
    const inner = withUsage
      ? {
          begin: async (init: Parameters<typeof stub.begin>[0]): Promise<LiveConversation> => ({
            ...(await stub.begin(init)),
            openingLine: 'Hello there',
            usage: () => engine,
          }),
        }
      : stub;
    const host = withEvents(inner, bus, {
      scopeId: SCOPE_ID,
      channel: CHANNEL,
      clock,
      runtimeId: 'fake-runtime',
      modelId: 'fake-model',
      opening: (line) => line,
    });
    const conversation = await host.begin({
      channelSessionRef: 'call-1',
      contact: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' },
    });
    return { clock, seen, conversation };
  }

  it('ahead of session.ended, once, when the conversation finishes', async () => {
    const { clock, seen, conversation } = await setup(true);
    await runTurn(conversation.handler, partyTurn(conversation.sessionId, 'hi'));
    clock.advance(42_000);
    await conversation.finish({ by: 'caller_hung_up' });
    await conversation.finish({ by: 'caller_hung_up' });
    const types = seen.map((e) => e.type);
    expect(types.slice(-2)).toEqual(['usage.recorded', 'session.ended']);
    expect(types.filter((t) => t === 'usage.recorded')).toHaveLength(1);
    const usage = seen.find((e) => e.type === 'usage.recorded');
    expect(usage?.untrusted).toBeUndefined();
    expect(usage?.data).toEqual({
      items: [
        { capability: 'carrier', adapterId: 'phone-test', unit: 'ms', amount: 42_000 },
        { capability: 'stt', adapterId: 'fake-runtime', unit: 'ms', amount: 42_000 },
        // The opening line, the model's replies and the operator's lines.
        { capability: 'tts', adapterId: 'fake-runtime', unit: 'chars', amount: 'Hello there'.length + 30 + 12 },
        { capability: 'model', adapterId: 'fake-model', unit: 'input_tokens', amount: 120 },
        { capability: 'model', adapterId: 'fake-model', unit: 'output_tokens', amount: 40 },
      ],
    });
  });

  it('not for a discarded conversation, which has no record', async () => {
    const { seen, conversation } = await setup(false);
    conversation.discard?.();
    expect(seen.map((e) => e.type)).not.toContain('usage.recorded');
    expect(seen.map((e) => e.type)).toContain('session.ended');
  });
});
