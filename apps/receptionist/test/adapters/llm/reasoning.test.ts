import { Secret } from '@cardea/conversation';
import { describe, expect, it, vi } from 'vitest';
import { createAiSdkLlm } from '../../../src/adapters/llm/ai-sdk.js';
import { type LlmProviderId, MODEL_SUGGESTIONS } from '../../../src/adapters/llm/models.js';
import { decisionRequest } from '../../support/mock-model.js';

type Body = {
  generationConfig?: { thinkingConfig?: unknown };
  reasoning?: unknown;
  reasoning_effort?: unknown;
  thinking?: { type?: string };
  output_config?: { effort?: string };
};

/** The request body one model call puts on the wire, through the real provider package. */
async function wire(providerId: LlmProviderId, model: string): Promise<Body> {
  let body: Body | undefined;
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    body = JSON.parse(String(init?.body));
    return new Response('{"error":{"message":"stubbed"}}', {
      status: 503,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  const llm = createAiSdkLlm({
    providerId,
    model,
    apiKey: Secret.of('cardea-sentinel-key-0000'),
    baseUrl: 'http://127.0.0.1:11434/v1',
    fetchImpl,
  });
  await expect(llm.generate(decisionRequest())).rejects.toMatchObject({ kind: 'unavailable' });
  if (body === undefined) throw new Error('nothing was sent');
  return body;
}

// Hidden reasoning counts against the turn's output tokens: on its default, gemini-3.5-flash spent up to 382 of
// 400 and returned half a JSON object, which the caller heard as "I did not catch that" (PANT-2428).
describe('hidden reasoning', () => {
  it.each([
    ['gemini-3.5-flash', { thinkingLevel: 'minimal' }],
    ['gemini-3.5-flash-lite', { thinkingLevel: 'minimal' }],
    // This alias points at a model that refuses `minimal` with a 400.
    ['gemini-flash-latest', { thinkingLevel: 'low' }],
  ])('%s is asked for the least it supports', async (model, thinking) => {
    expect((await wire('google', model)).generationConfig?.thinkingConfig).toEqual(thinking);
  });

  // The suggestions come from the model study (PANT-2911), which ran every one of them through this adapter.
  it.each(MODEL_SUGGESTIONS.google.suggested)(
    'the suggested Google model %s is asked for the least it supports',
    async (model) => {
      const level = (await wire('google', model)).generationConfig?.thinkingConfig as { thinkingLevel?: string };
      expect(['minimal', 'low']).toContain(level?.thinkingLevel);
    },
  );

  it.each(MODEL_SUGGESTIONS.openai.suggested)('%s is asked for none', async (model) => {
    expect((await wire('openai', model)).reasoning).toEqual({ effort: 'none' });
  });

  it.each(MODEL_SUGGESTIONS.anthropic.suggested)('%s does not think before it answers', async (model) => {
    const body = await wire('anthropic', model);
    expect(['disabled', 'between_tools', undefined]).toContain(body.thinking?.type);
    expect(body.thinking !== undefined || body.output_config?.effort === 'low').toBe(true);
  });

  it('sends an OpenAI-compatible server no reasoning setting', async () => {
    const body = await wire('openai-compatible', 'a-local-model');
    expect(body).not.toHaveProperty('reasoning_effort');
    expect(body).not.toHaveProperty('reasoning');
  });

  it('prints nothing about the setting it mapped', async () => {
    const printed = [vi.spyOn(process, 'emitWarning'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'info')];
    const answer = JSON.stringify({ say: 'Who is calling?', action: null, facts: {} });
    const fetchImpl = (async () =>
      Response.json({
        candidates: [{ content: { role: 'model', parts: [{ text: answer }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
      })) as typeof fetch;
    const apiKey = Secret.of('cardea-sentinel-key-0000');
    const llm = createAiSdkLlm({ providerId: 'google', model: 'gemini-3.5-flash', apiKey, fetchImpl });
    expect((await llm.generate(decisionRequest())).value).toMatchObject({ say: 'Who is calling?' });
    for (const spy of printed) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });
});
