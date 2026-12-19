// PANT-2889: every finished conversation publishes its usage facts (carrier and STT time, TTS
// characters, model tokens) per adapter, ahead of `session.ended`. Facts only, no prices (D8).
import type { RealtimeGovernor, RealtimeInput, RealtimeVerdict } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import type { LiveConversation } from '../../src/contracts/index.js';
import { type ConversationEvent, createEventBus, usageItems, withEvents } from '../../src/events/index.js';
import { CHANNEL, fakeClock, partyTurn, runTurn, SCOPE_ID } from '../support/record-events.js';
import { createStubHost } from '../support/stub-host.js';

const engine = { inputTokens: 120, outputTokens: 40, operatorChars: 12 };

describe('usageItems', () => {
  it('counts the carrier, the speech adapters and the model of a phone call, each under its adapter', () => {
    expect(
      usageItems({
        channel: { id: 'channel.phone-plivo', kind: 'live' },
        speech: { stt: 'channel.phone-plivo', tts: 'tts.elevenlabs' },
        modelId: 'model.anthropic',
        connectedMs: 61_234.4,
        engine,
        spokenChars: 50,
      }),
    ).toEqual([
      { capability: 'carrier', adapterId: 'channel.phone-plivo', unit: 'ms', amount: 61_234 },
      { capability: 'stt', adapterId: 'channel.phone-plivo', unit: 'ms', amount: 61_234 },
      // The spoken lines and the operator's lines.
      { capability: 'tts', adapterId: 'tts.elevenlabs', unit: 'chars', amount: 62 },
      { capability: 'model', adapterId: 'model.anthropic', unit: 'input_tokens', amount: 120 },
      { capability: 'model', adapterId: 'model.anthropic', unit: 'output_tokens', amount: 40 },
    ]);
  });

  it('has no STT where the model hears the caller, and no carrier or speech when typed', () => {
    const base = { modelId: 'gemini-live', connectedMs: 5000, engine, spokenChars: 9 };
    expect(
      usageItems({ ...base, channel: { id: 'channel.phone-plivo', kind: 'live' }, speech: { tts: 'tts.google' } }).map(
        (i) => `${i.capability}:${i.adapterId}`,
      ),
    ).toEqual(['carrier:channel.phone-plivo', 'tts:tts.google', 'model:gemini-live', 'model:gemini-live']);
    expect(
      usageItems({ ...base, channel: { id: 'console', kind: 'message' }, speech: { stt: 'a.b', tts: 'a.b' } }).map(
        (i) => i.capability,
      ),
    ).toEqual(['model', 'model']);
  });

  it('never carries an id the event schema refuses, and no negative amount', () => {
    const items = usageItems({
      channel: { id: 'not an id!', kind: 'live' },
      speech: { stt: 'unknown', tts: 'bad id' },
      connectedMs: -5,
      engine: { inputTokens: Number.NaN, outputTokens: -1, operatorChars: 0 },
      spokenChars: 0,
    });
    expect(items).toEqual([
      { capability: 'model', adapterId: 'unknown', unit: 'input_tokens', amount: 0 },
      { capability: 'model', adapterId: 'unknown', unit: 'output_tokens', amount: 0 },
    ]);
  });
});

const SCRIPTED = "I'm sorry, I can't help with that.";

describe('the host decorator publishes usage', () => {
  async function setup(withUsage: boolean) {
    const clock = fakeClock();
    const bus = createEventBus({ clock });
    const seen: ConversationEvent[] = [];
    bus.subscribe({ scopeId: SCOPE_ID }, (e) => {
      seen.push(e);
    });
    // The second reply stands for an engine line (an apology, a refusal), which the stub also marks
    // `system_notice`: the caller hears it in the same voice.
    const stub = createStubHost({ replies: ['one', SCRIPTED] });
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
      modelId: 'fake-model',
      speech: async () => ({ stt: 'fake-stt', tts: 'fake-tts' }),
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
    await runTurn(conversation.handler, partyTurn(conversation.sessionId, 'again'));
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
        { capability: 'stt', adapterId: 'fake-stt', unit: 'ms', amount: 42_000 },
        // The opening line, the model's reply, the engine's line and the operator's lines.
        {
          capability: 'tts',
          adapterId: 'fake-tts',
          unit: 'chars',
          amount: 'Hello there'.length + 'one'.length + SCRIPTED.length + 12,
        },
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

  it('with no speech counted when the path cannot tell its adapters', async () => {
    const clock = fakeClock();
    const bus = createEventBus({ clock });
    const seen: ConversationEvent[] = [];
    bus.subscribe({ scopeId: SCOPE_ID }, (e) => {
      seen.push(e);
    });
    const host = withEvents(createStubHost({ replies: [] }), bus, {
      scopeId: SCOPE_ID,
      channel: CHANNEL,
      clock,
      speech: () => {
        throw new Error('no voice');
      },
    });
    const conversation = await host.begin({
      channelSessionRef: 'call-1',
      contact: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' },
    });
    clock.advance(1000);
    await conversation.finish({ by: 'caller_hung_up' });
    const usage = seen.find((e) => e.type === 'usage.recorded');
    expect(usage?.data).toEqual({ items: [{ capability: 'carrier', adapterId: 'phone-test', unit: 'ms', amount: 1000 }] });
  });

  it('counts the fixed lines of a speech-to-speech session for the TTS voice, not the model\'s own', async () => {
    const clock = fakeClock();
    const bus = createEventBus({ clock });
    const seen: ConversationEvent[] = [];
    bus.subscribe({ scopeId: SCOPE_ID }, (e) => {
      seen.push(e);
    });
    const allow: RealtimeVerdict = { verdict: 'allow' };
    const governor = {
      sessionId: 's',
      signal: new AbortController().signal,
      functions: [],
      observe: (input: RealtimeInput): RealtimeVerdict =>
        input.type === 'heard' ? ({ verdict: 'refuse', reason: 'off_topic', line: SCRIPTED } as RealtimeVerdict) : allow,
      call: async () => ({ output: {} }),
    } as unknown as RealtimeGovernor;
    const stub = createStubHost({ replies: [] });
    const host = withEvents(
      {
        begin: async (init: Parameters<typeof stub.begin>[0]): Promise<LiveConversation> => ({
          ...(await stub.begin(init)),
          realtime: governor,
          usage: () => ({ inputTokens: 1, outputTokens: 2, operatorChars: 0 }),
        }),
      },
      bus,
      { scopeId: SCOPE_ID, channel: CHANNEL, clock, modelId: 'gemini-live', speech: () => ({ tts: 'fake-tts' }) },
    );
    const conversation = await host.begin({
      channelSessionRef: 'call-1',
      contact: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' },
    });
    const tapped = conversation.realtime as RealtimeGovernor;
    tapped.observe({ type: 'reply_delta', responseId: 'r1', text: 'The model speaks this itself.' });
    tapped.observe({ type: 'reply_done', responseId: 'r1' });
    tapped.observe({ type: 'heard', turn: partyTurn('s', 'something off topic') });
    await conversation.finish({ by: 'caller_hung_up' });
    const usage = seen.find((e) => e.type === 'usage.recorded');
    expect(usage?.data.items).toContainEqual({
      capability: 'tts',
      adapterId: 'fake-tts',
      unit: 'chars',
      amount: SCRIPTED.length,
    });
    expect(usage?.data.items.map((i: { capability: string }) => i.capability)).not.toContain('stt');
  });
});
