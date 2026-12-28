// A model server on this machine loads its model on demand, which takes seconds. `warm` makes it load
// before a caller waits for it: one short request with fixed text, never to an endpoint elsewhere.
import { LlmError } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createAiSdkLlm } from '../../../src/adapters/llm/ai-sdk.js';

const never = new AbortController().signal;

function compatible(baseUrl: string, answer: (init?: RequestInit) => Promise<Response>) {
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return answer(init);
  }) as typeof fetch;
  return { bodies, llm: createAiSdkLlm({ providerId: 'openai-compatible', model: 'local', baseUrl, fetchImpl }) };
}

const ok = async () =>
  Response.json({
    id: '1',
    object: 'chat.completion',
    created: 0,
    model: 'local',
    choices: [{ index: 0, message: { role: 'assistant', content: 'Hi' }, finish_reason: 'length' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });

describe('warming a local model', () => {
  it('asks a server on this machine for one token on a fixed prompt', async () => {
    const { bodies, llm } = compatible('http://127.0.0.1:11434/v1', ok);
    await llm.warm?.(never);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ model: 'local', max_tokens: 1, messages: [{ role: 'user', content: 'Hello' }] });
    expect(Object.keys(bodies[0] ?? {})).not.toContain('response_format');
  });

  it('asks once while the model is still loading, and again afterwards', async () => {
    let loaded = () => {};
    const loading = new Promise<void>((resolve) => {
      loaded = resolve;
    });
    const { bodies, llm } = compatible('http://localhost:11434/v1', () => loading.then(ok));
    const both = [llm.warm?.(never), llm.warm?.(never)];
    loaded();
    await Promise.all(both);
    expect(bodies).toHaveLength(1);
    await llm.warm?.(never);
    expect(bodies).toHaveLength(2);
  });

  it('fails with a plain LlmError, and stops when told to', async () => {
    const down = compatible('http://127.0.0.1:11434/v1', async () => new Response('secret detail', { status: 503 }));
    const failure = await down.llm.warm?.(never).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LlmError);
    expect(String(failure)).not.toContain('secret detail');
    const stuck = compatible(
      'http://127.0.0.1:11434/v1',
      (init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal;
          if (signal?.aborted) reject(signal.reason);
          signal?.addEventListener('abort', () => reject(signal.reason));
        }),
    );
    const closing = new AbortController();
    const asked = stuck.llm.warm?.(closing.signal);
    closing.abort();
    await expect(asked).rejects.toBeInstanceOf(LlmError);
  });

  it('is not there for an endpoint elsewhere or a hosted provider', () => {
    expect(compatible('https://models.example.com/v1', ok).llm.warm).toBeUndefined();
    for (const providerId of ['openai', 'anthropic', 'google'] as const) {
      expect(createAiSdkLlm({ providerId, model: 'm' }).warm).toBeUndefined();
    }
  });
});
