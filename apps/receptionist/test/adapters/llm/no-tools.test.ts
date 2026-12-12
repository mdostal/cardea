import { Secret, TurnDecisionSchema } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createAiSdkLlm } from '../../../src/adapters/llm/ai-sdk.js';
import { decisionRequest, LLM_PROVIDERS, MOCK_DECISION, MOCK_USAGE, mockLlm } from '../../support/mock-model.js';

const SENTINEL_KEY = 'cardea-sentinel-key-0000';

/** Every object key anywhere in a JSON value. */
function keysIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysIn);
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, inner]) => [key, ...keysIn(inner)]);
  }
  return [];
}

type Body = Record<string, unknown>;

/** The value at `path` inside a JSON body, or `undefined`. */
function at(body: unknown, ...path: string[]): unknown {
  let value = body;
  for (const key of path) value = value && typeof value === 'object' ? (value as Body)[key] : undefined;
  return value;
}

/** Where each provider puts the JSON-schema response format in its request body (checked at build time). */
const FORMAT_ON_WIRE: Record<(typeof LLM_PROVIDERS)[number], (body: Body) => unknown> = {
  openai: (body) => at(body, 'text', 'format', 'type'),
  anthropic: (body) => at(body, 'output_config', 'format', 'type'),
  google: (body) => at(body, 'generationConfig', 'responseMimeType'),
  'openai-compatible': (body) => at(body, 'response_format', 'type'),
};
const FORMAT_VALUE = {
  openai: 'json_schema',
  anthropic: 'json_schema',
  google: 'application/json',
  'openai-compatible': 'json_schema',
};

describe('structured output without tools', () => {
  it.each(LLM_PROVIDERS)('%s sends no tools', async (providerId) => {
    // Over the SDK's mock model: what the provider layer is asked for.
    const { model, adapter } = mockLlm(providerId);
    const response = await adapter.generate(decisionRequest());
    expect(model.doGenerateCalls).toHaveLength(1);
    const call = model.doGenerateCalls[0];
    expect(call?.tools).toBeUndefined();
    // The SDK hands every provider its default `{ type: 'auto' }` even with no tools (ai 7.1.5); it is not a
    // choice of any tool, and the wire check below shows each provider drops it when there are no tools.
    expect(call?.toolChoice === undefined || call?.toolChoice?.type === 'auto').toBe(true);
    expect(call?.responseFormat).toMatchObject({ type: 'json', schema: expect.objectContaining({ type: 'object' }) });
    expect(call?.maxOutputTokens).toBe(256);
    expect(response.value).toEqual(MOCK_DECISION);
    expect(response.usage).toEqual({ inputTokens: MOCK_USAGE.input, outputTokens: MOCK_USAGE.output });
    expect(TurnDecisionSchema.safeParse(response.value).success).toBe(true);

    // Through the real provider package on a stubbed fetch: what would go on the wire.
    const bodies: Body[] = [];
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response('{"error":{"message":"stubbed"}}', {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const wired = createAiSdkLlm({
      providerId,
      model: 'stub-model',
      apiKey: Secret.of(SENTINEL_KEY),
      baseUrl: 'http://127.0.0.1:11434/v1',
      fetchImpl,
    });
    await expect(wired.generate(decisionRequest())).rejects.toMatchObject({ kind: 'unavailable' });
    expect(bodies).toHaveLength(1);
    const body = bodies[0] ?? {};
    const keys = keysIn(body).map((key) => key.toLowerCase());
    for (const banned of ['tools', 'tool_choice', 'toolchoice', 'toolconfig', 'tool_config', 'functions']) {
      expect(keys).not.toContain(banned);
    }
    expect(FORMAT_ON_WIRE[providerId](body)).toBe(FORMAT_VALUE[providerId]);
    // The rules are the only system text on the wire.
    expect(JSON.stringify(body)).not.toContain(SENTINEL_KEY);
  });
});
