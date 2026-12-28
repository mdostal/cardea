// Metric engine.turn_overhead_ms: mean per-turn engine time over 1,000 turns with an instant fake model.
// The model answers synchronously from a fixed decision, so the time measured is the engine's.
// Target 5 ms; the assertion is loose (a shared host is noisy) and the measured value is printed.
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import type { LlmAdapter, LlmRequest, LlmResponse } from '../../src/index.js';
import { limits, say, start, turn } from './support.js';

const TURNS = 1_000;

function instantLlm(): LlmAdapter {
  let n = 0;
  return {
    id: 'llm.instant',
    async generate<T>(_req: LlmRequest<T>): Promise<LlmResponse<T>> {
      n += 1;
      return {
        value: say(`Reply number ${n}.`) as unknown as T,
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: 'stop',
        model: 'instant-1',
      };
    },
  };
}

describe('engine.turn_overhead_ms', () => {
  it('mean per-turn engine time over 1,000 turns', async () => {
    const big = limits({ maxTurns: TURNS + 100, maxRepeatedReplies: TURNS, maxCostUnits: 1_000_000 });
    const warm = await start({ llm: instantLlm(), limits: big });
    for (let i = 0; i < 50; i += 1) await turn(warm, `warm up ${i}`);

    const conversation = await start({ llm: instantLlm(), limits: big });
    const startedAt = performance.now();
    for (let i = 0; i < TURNS; i += 1) await turn(conversation, `turn ${i}`);
    const meanMs = (performance.now() - startedAt) / TURNS;

    expect(conversation.state().turns).toBe(TURNS);
    expect(conversation.outcome()).toBeUndefined();
    console.log(`engine.turn_overhead_ms mean=${meanMs.toFixed(4)} turns=${TURNS}`);
    expect(meanMs).toBeLessThan(50);
  });
});
