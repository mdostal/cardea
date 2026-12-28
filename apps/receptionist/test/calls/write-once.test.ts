import { describe, expect, it } from 'vitest';
import { createCallHost } from '../../src/calls/host.js';
import { ATTESTED, drain, engineConfig, fakeLlm, finishDeps, memorySpy, partyTurn, recordingSink } from './support.js';

describe('write once', () => {
  it('no writes in the audio path', async () => {
    const memory = memorySpy();
    const sink = recordingSink();
    let answer: unknown = { say: 'Who is calling, please?', action: null };
    const llm = {
      ...fakeLlm(undefined),
      async generate<T>() {
        return {
          value: answer as T,
          usage: { inputTokens: 1, outputTokens: 1 },
          finishReason: 'stop' as const,
          model: 'fake-1',
        };
      },
    };
    const host = createCallHost({
      engine: engineConfig(llm),
      memory,
      finish: finishDeps({ sink, summary: { llm: fakeLlm({ summary: 'The caller says they are Sam.' }) } }),
      newSessionId: () => 'session-w',
    });
    const live = await host.begin({ channelSessionRef: 'console-1', contact: ATTESTED });
    await drain(live.handler(partyTurn(live.sessionId, ATTESTED, 'Hello.'), live.signal));
    await drain(live.handler(partyTurn(live.sessionId, ATTESTED, 'Sam Example, about an order.'), live.signal));
    answer = {
      say: 'I will pass that on.',
      action: { type: 'take_message', message: { callerName: 'Sam Example', reason: 'an order' } },
    };
    await drain(live.handler(partyTurn(live.sessionId, ATTESTED, 'Please take a message.'), live.signal));
    live.tick();

    // During the call: zero store writes, zero memory writes.
    expect(memory.puts).toEqual([]);
    expect(sink.entries).toEqual([]);
    expect(live.outcome()?.action.type).toBe('take_message');

    const outcome = await live.finish({ by: 'engine' });
    // Finishing twice is one finish.
    expect(await live.finish({ by: 'caller_hung_up' })).toEqual(outcome);
    expect(outcome.kind).toBe('message_taken');
    expect(sink.entries).toHaveLength(1);
    expect(sink.entries[0]?.outcome).toEqual(outcome);
    expect(sink.entries[0]?.callerAssurance).toBe('carrier_attested');
    expect(sink.entries[0]?.memory).toBe('remembered');
    expect(memory.puts.map((p) => p.key)).toEqual(['call/session-w', 'last_call']);
  });
});
