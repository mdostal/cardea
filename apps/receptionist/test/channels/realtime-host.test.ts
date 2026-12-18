// PANT-2921 (story A's host wiring): on a speech-to-speech path the host runs each session on the
// engine's realtime governor, with the runtime's cost mapping and the session's guard, and hands the
// runtime the rules as instructions. The guard refuses a reply that speaks the rules; the model never
// sees a caller turn through the handler.
import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { GEMINI_LIVE_COST_MAPPING } from '../../src/adapters/voice-runtime/gemini-live/runtime.js';
import { createConversationHost } from '../../src/channels/host.js';
import { scriptedLlm } from '../../src/channels/scripted.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { baseConfig } from '../screening/fixtures.js';
import { fakeClock } from '../support/scripted-conversation.js';

describe('the host on a speech-to-speech path', () => {
  it('builds a realtime governor with the rules as instructions', async () => {
    const time = fakeClock();
    const config = baseConfig();
    const safety = createSafetyFactories({
      limits: firstNumberLimits,
      clock: time.clock,
      secrets: () => [],
      internalNames: () => [],
    });
    const asked: unknown[] = [];
    const llm = scriptedLlm([]);
    const host = createConversationHost({
      loadConfig: async () => config,
      llm: async () => ({ ...llm, complete: async (...args: unknown[]) => void asked.push(args) }) as never,
      clock: time.clock,
      newId: () => 'live-0001',
      outcomeSink: { record: async () => {} },
      guardFactory: safety.guardFactory,
      monitorFactory: safety.monitorFactory,
      realtime: { costMapping: GEMINI_LIVE_COST_MAPPING, guardOptions: safety.guardOptions },
      limits: firstNumberLimits,
    });
    const live = await host.begin({
      channelSessionRef: 'stream-fixture-1',
      contact: { contactId: 'contact-fixture-1', assurance: 'claimed' },
    });
    const governor = live.realtime;
    expect(governor).toBeDefined();
    const instructions = (live as { realtimeInstructions?: string }).realtimeInstructions ?? '';
    expect(instructions.length).toBeGreaterThan(100);
    expect(governor?.functions.map((fn) => fn.name)).toContain('end');

    // A reply that quotes eight words of the rules in a row is refused.
    const words = instructions.split(/\s+/).filter((word) => /^[A-Za-z]+$/.test(word));
    const run = words.slice(10, 30).join(' ');
    const verdict = governor?.observe({ type: 'reply_delta', responseId: 'r1', text: `Sure: ${run}.` });
    expect(verdict?.verdict).toBe('refuse');

    // Usage counts against the cost limit with the runtime's mapping.
    governor?.observe({ type: 'usage', usage: { inputAudioTokens: 100, outputAudioTokens: 10 } });
    expect(governor?.state().counters.costUnits).toBe(100 * 1 + 10 * 4);
    expect(asked).toEqual([]);
    await live.finish({ by: 'caller_hung_up' });
  });
});
