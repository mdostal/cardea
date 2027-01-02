import { createRulesProvider } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import type {
  CallOutcome,
  LiveChannelAdapter,
  MessageChannelAdapter,
  NumbersAdapter,
  ScreeningPolicy,
  VoiceRuntimeAdapter,
} from '../../src/contracts/index.js';
import { createStubHost } from '../support/stub-host.js';

const contact = { contactId: 'ct_000000000000000000000000', assurance: 'claimed' } as const;

describe('application contracts', () => {
  it('every contract is implementable', async () => {
    const message: MessageChannelAdapter = {
      traits: { kind: 'message', features: ['text'] },
      identity: { kind: 'scripted', assurance: 'claimed', selfPairing: false },
      limits: { maxTextLength: 4000 },
      listen: async () => {},
      deliver: async () => ({ messageRef: 'm1' }),
      run: async () => {},
      dispose: async () => {},
    };
    const live: LiveChannelAdapter = {
      traits: { kind: 'live', features: ['audio', 'dtmf'] },
      run: async () => {},
      dispose: async () => {},
      forward: async (_sessionId, target, mode) => ({ targetId: target.id, mode, reached: 'unknown' }),
    };
    const wrongKind: MessageChannelAdapter = {
      // @ts-expect-error a message channel cannot claim the live kind
      traits: { kind: 'live', features: [] },
      identity: { kind: 'scripted', assurance: 'claimed', selfPairing: false },
      limits: { maxTextLength: 4000 },
      listen: async () => {},
      deliver: async () => ({ messageRef: 'm1' }),
      run: async () => {},
      dispose: async () => {},
    };

    const runtime: VoiceRuntimeAdapter = {
      runtimeId: 'runtime.fake',
      capabilities: {
        warmTransfer: false,
        audioRecording: false,
        bargeIn: true,
        textOnlyTurns: true,
        operatorSpeech: false,
        speechToSpeech: false,
      },
      attach: async ({ onEvent }) => onEvent({ type: 'first_audio', atMs: 0 }),
      terminate: async () => {},
      dispose: async () => {},
    };
    const numbers: NumbersAdapter = {
      connect: async () => ({ accountLabel: 'Example account', trial: true }),
      filters: () => ({
        areaCode: false,
        town: false,
        region: false,
        townNeedsRegion: false,
        digits: false,
        tollFree: false,
      }),
      search: async () => ({ offers: [{ offerId: 'o1', e164: '+13125550100', capabilities: { voice: true } }] }),
      buy: async (offerId) => ({ numberId: `n-${offerId}`, e164: '+13125550100' }),
      list: async () => [],
      bind: async () => {},
    };
    const rules = createRulesProvider({ shipped: 'Fixed rules.' });
    const policy: ScreeningPolicy = {
      rules: () => rules.rules(),
      gate: (action) => (action.type === 'forward' ? { type: 'take_message', message: {} } : action),
      openingLine: (mode) => (mode === 'screen' ? 'Hello, how can I help?' : 'Please leave a message.'),
    };

    const host = createStubHost({ replies: ['Hello.'] });
    await message.run(host, new AbortController().signal);
    expect(await live.forward('s1', { id: 'front-desk', label: 'Front desk', e164: '+13125550100' }, 'cold')).toEqual({
      targetId: 'front-desk',
      mode: 'cold',
      reached: 'unknown',
    });
    const events: string[] = [];
    const conversation = await host.begin({ channelSessionRef: 'ref-1', contact });
    await runtime.attach({ sessionId: 's1', contact, conversation, onEvent: (e) => events.push(e.type) });
    expect(events).toEqual(['first_audio']);
    expect(await numbers.buy('o1', { e164: '+13125550100' })).toEqual({ numberId: 'n-o1', e164: '+13125550100' });
    expect(policy.gate({ type: 'forward', targetId: 'front-desk' }, emptyState)).toEqual({
      type: 'take_message',
      message: {},
    });
    expect(policy.rules().text).toBe('Fixed rules.');
    expect(wrongKind).toBeDefined();
  });

  it('CallOutcome switch is exhaustive', () => {
    const describeOutcome = (outcome: CallOutcome): string => {
      switch (outcome.kind) {
        case 'forwarded':
          return `forwarded to ${outcome.targetId}`;
        case 'message_taken':
          return `message ${outcome.messageId}`;
        case 'ended':
          return `ended: ${outcome.why}`;
        default: {
          const unreachable: never = outcome;
          return unreachable;
        }
      }
    };
    // Dropping a case makes the default branch fail to compile.
    const missingCase = (outcome: CallOutcome): string => {
      switch (outcome.kind) {
        case 'forwarded':
        case 'message_taken':
          return outcome.kind;
        default: {
          // @ts-expect-error `ended` is not handled, so the outcome is not `never`
          const unreachable: never = outcome;
          return unreachable;
        }
      }
    };
    expect(describeOutcome({ kind: 'ended', why: 'limit_turns' })).toBe('ended: limit_turns');
    expect(missingCase({ kind: 'forwarded', targetId: 'front-desk', mode: 'simulated', reached: 'yes' })).toBe(
      'forwarded',
    );
  });

  it('the stub host scripts a conversation without an engine', async () => {
    const host = createStubHost({
      replies: ['Who is calling?', 'I will take a message.'],
      outcome: { action: { type: 'take_message', message: { reason: 'a delivery' } }, cause: 'decision' },
    });
    const conversation = await host.begin({ channelSessionRef: 'ref-1', contact });
    const turn = (text: string) => ({
      sessionId: conversation.sessionId,
      contact,
      modality: 'text' as const,
      parts: [{ type: 'text' as const, text, origin: 'party' as const }],
    });
    const seen: string[] = [];
    for (const text of ['Hello', 'A delivery']) {
      for await (const event of conversation.handler(turn(text), new AbortController().signal)) seen.push(event.type);
    }
    expect(seen).toEqual(['reply', 'reply', 'end']);
    expect(conversation.signal.aborted).toBe(true);
    expect(conversation.outcome()?.action.type).toBe('take_message');
    expect(await conversation.finish({ by: 'engine' })).toEqual({ kind: 'ended', why: 'completed' });
    expect(host.sessions[0]?.turns).toEqual(['Hello', 'A delivery']);
  });
});

const emptyState = {
  turns: 0,
  counters: {
    dtmf: 0,
    outputChars: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUnits: 0,
    repeatedReplies: 0,
    modelFailures: 0,
    forwardsDowngraded: 0,
  },
  facts: {},
  history: [],
  ended: false,
};
