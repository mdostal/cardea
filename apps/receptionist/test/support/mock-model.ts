// The AI SDK's mock language model, wrapped for the llm adapter tests
// (s1-llm-ai-sdk), and the `llmConformance` suite every llm adapter passes.
// No network: the mock answers in process. Test-only: `src/` never imports it.
import {
  createRulesProvider,
  type LlmAdapter,
  type LlmRequest,
  type TurnDecision,
  TurnDecisionSchema,
} from '@cardea/conversation';
import { defineConformance, type Harness } from '@cardea/conversation/testing';
import { MockLanguageModelV4 } from 'ai/test';
import type { expect } from 'vitest';
import { llmOverModel } from '../../src/adapters/llm/ai-sdk.js';
import type { LlmProviderId } from '../../src/adapters/llm/models.js';

export const LLM_PROVIDERS: readonly LlmProviderId[] = ['openai', 'anthropic', 'google', 'openai-compatible'];

/** A decision a mocked model returns. */
export const MOCK_DECISION: TurnDecision = {
  say: 'Thanks for calling. Who would you like to reach?',
  action: null,
  facts: { reason: 'a delivery question' },
};

export const MOCK_USAGE = { input: 120, output: 30 };

type DoGenerate = ConstructorParameters<typeof MockLanguageModelV4>[0] extends infer O
  ? O extends { doGenerate?: infer G }
    ? G
    : never
  : never;
type DoGenerateFn = Extract<DoGenerate, (...args: never[]) => unknown>;
export type MockCallOptions = Parameters<DoGenerateFn>[0];

/** A mock model result whose text is `text`, with `MOCK_USAGE`. */
export function textResult(text: string) {
  return {
    content: [{ type: 'text' as const, text }],
    finishReason: { unified: 'stop' as const, raw: undefined },
    usage: {
      inputTokens: { total: MOCK_USAGE.input, noCache: MOCK_USAGE.input, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: MOCK_USAGE.output, text: MOCK_USAGE.output, reasoning: 0 },
    },
    warnings: [],
  };
}

/** A mock model that answers every call with `text`, or runs `doGenerate` when given one. */
export function mockModel(answer: string | DoGenerateFn = JSON.stringify(MOCK_DECISION), modelId = 'mock-model') {
  return new MockLanguageModelV4({
    modelId,
    doGenerate: typeof answer === 'string' ? async () => textResult(answer) : answer,
  });
}

/** One provider's adapter over a mock model, with the mock to inspect. */
export function mockLlm(providerId: LlmProviderId, answer?: string | DoGenerateFn) {
  const model = mockModel(answer);
  return { model, adapter: llmOverModel(providerId, 'mock-model', model) };
}

/** A decision request with rules, a party turn and no history. */
export function decisionRequest(overrides: Partial<LlmRequest<TurnDecision>> = {}): LlmRequest<TurnDecision> {
  return {
    input: {
      rules: createRulesProvider({ shipped: 'You are the receptionist. Follow these rules.' }).rules(),
      context: [{ type: 'text', text: 'Hello, is anyone there?', origin: 'party' }],
    },
    history: [],
    schema: TurnDecisionSchema,
    maxOutputTokens: 256,
    timeoutMs: 5_000,
    signal: new AbortController().signal,
    noTools: { __noTools: true },
    ...overrides,
  };
}

/**
 * The suite every llm adapter passes, on a model that answers `MOCK_DECISION`.
 * A plain function of the harness, shaped for `defineConformance`.
 */
export const llmConformance = defineConformance('llm', (adapter, h: Harness<typeof expect>) => {
  h.it('names itself as an llm adapter', async () => {
    const llm = (await adapter()) as LlmAdapter;
    h.expect(llm.id).toMatch(/^llm\.[a-z-]+$/);
  });

  h.it('returns the decision parsed against the schema, with usage', async () => {
    const llm = (await adapter()) as LlmAdapter;
    const response = await llm.generate(decisionRequest());
    h.expect(response.value).toEqual(MOCK_DECISION);
    h.expect(response.usage).toEqual({ inputTokens: MOCK_USAGE.input, outputTokens: MOCK_USAGE.output });
    h.expect(response.finishReason).toBe('stop');
    h.expect(response.model).toBeTypeOf('string');
  });

  h.it('rejects an aborted call with a timeout that is not retried', async () => {
    const llm = (await adapter()) as LlmAdapter;
    const controller = new AbortController();
    controller.abort();
    await h
      .expect(llm.generate(decisionRequest({ signal: controller.signal })))
      .rejects.toMatchObject({ name: 'LlmError', kind: 'timeout', retryable: false });
  });
});
