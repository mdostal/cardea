import { type LlmError, Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createAiSdkLlm } from '../../../src/adapters/llm/ai-sdk.js';
import { decisionRequest, LLM_PROVIDERS, mockLlm } from '../../support/mock-model.js';

const SENTINEL_KEY = 'cardea-sentinel-key-0000';

type Provider = (typeof LLM_PROVIDERS)[number];

/** An adapter over the real provider package whose `fetch` answers with `respond`. */
function overFetch(providerId: Provider, respond: (init: RequestInit | undefined) => Promise<Response>) {
  const fetchImpl = ((_url: string | URL | Request, init?: RequestInit) => respond(init)) as typeof fetch;
  return createAiSdkLlm({
    providerId,
    model: 'stub-model',
    apiKey: Secret.of(SENTINEL_KEY),
    baseUrl: 'http://127.0.0.1:11434/v1',
    fetchImpl,
  });
}

/** A provider error response that echoes the key, as some providers do. */
function status(code: number) {
  return async () =>
    new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${SENTINEL_KEY}`, code } }), {
      status: code,
      headers: { 'content-type': 'application/json' },
    });
}

/** A fetch that never answers until its signal aborts. */
function hang(init: RequestInit | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
  });
}

async function failure(promise: Promise<unknown>): Promise<LlmError> {
  try {
    await promise;
  } catch (error) {
    return error as LlmError;
  }
  throw new Error('expected the call to fail');
}

describe('llm failures', () => {
  // What an operator reads in `cardea talk` and in the log (PANT-2524).
  it.each([
    ['openai', 402, 'llm.openai: the provider wants a payment for this key (HTTP 402)'],
    ['openai', 404, 'llm.openai: the provider has no such model or address (HTTP 404)'],
    ['openai', 429, 'llm.openai: the provider is limiting this key, or its account has no credit left (HTTP 429)'],
    ['openai', 400, 'llm.openai: the provider refused the request (HTTP 400)'],
    ['google', 400, 'llm.google: the provider refused the request, as it also does for an invalid API key (HTTP 400)'],
  ] as const)('says what %s meant by HTTP %i', async (providerId, code, message) => {
    const error = await failure(overFetch(providerId, status(code)).generate(decisionRequest()));
    expect(error.message).toBe(message);
  });

  it.each(LLM_PROVIDERS)('failures map to kinds; no key in messages (%s)', async (providerId) => {
    const errors: Array<[string, LlmError]> = [];
    const run = async (name: string, promise: Promise<unknown>) => {
      const error = await failure(promise);
      errors.push([name, error]);
      return error;
    };

    const malformed = mockLlm(providerId, '{"say": "Hello", "action": nul').adapter;
    expect(await run('malformed', malformed.generate(decisionRequest()))).toMatchObject({
      name: 'LlmError',
      kind: 'invalid_output',
      retryable: true,
    });
    const offSchema = mockLlm(
      providerId,
      JSON.stringify({ say: 'Hello', action: { type: 'dial', number: '1' } }),
    ).adapter;
    expect(await run('off schema', offSchema.generate(decisionRequest()))).toMatchObject({ kind: 'invalid_output' });

    expect(await run('401', overFetch(providerId, status(401)).generate(decisionRequest()))).toMatchObject({
      kind: 'auth',
      retryable: false,
    });
    expect(await run('403', overFetch(providerId, status(403)).generate(decisionRequest()))).toMatchObject({
      kind: 'auth',
    });
    expect(await run('429', overFetch(providerId, status(429)).generate(decisionRequest()))).toMatchObject({
      kind: 'rate_limit',
      retryable: true,
    });
    expect(await run('503', overFetch(providerId, status(503)).generate(decisionRequest()))).toMatchObject({
      kind: 'unavailable',
      retryable: true,
    });
    const network = overFetch(providerId, () => Promise.reject(new TypeError(`fetch failed for ${SENTINEL_KEY}`)));
    expect(await run('network', network.generate(decisionRequest()))).toMatchObject({ kind: 'unavailable' });

    const hung = overFetch(providerId, hang).generate(decisionRequest({ timeoutMs: 50 }));
    expect(await run('hang', hung)).toMatchObject({ kind: 'timeout', retryable: true });

    const controller = new AbortController();
    const aborted = overFetch(providerId, hang).generate(decisionRequest({ signal: controller.signal }));
    setTimeout(() => controller.abort(new Error(`cancelled ${SENTINEL_KEY}`)), 10);
    expect(await run('abort', aborted)).toMatchObject({ kind: 'timeout', retryable: false });

    // No message, string form or serialised form carries the key or the provider's text.
    for (const [name, error] of errors) {
      expect(error.name, name).toBe('LlmError');
      for (const text of [error.message, String(error), JSON.stringify(error), String(error.stack)]) {
        expect(text, name).not.toContain(SENTINEL_KEY);
        expect(text, name).not.toContain('Incorrect API key');
      }
      expect(error.message, name).toMatch(new RegExp(`^llm\\.${providerId}: `));
    }
  });

  it.each(['openai', 'anthropic', 'google'] as const)(
    '%s without a key fails as auth before any call',
    async (providerId) => {
      let calls = 0;
      const llm = createAiSdkLlm({
        providerId,
        model: 'stub-model',
        fetchImpl: (async () => {
          calls += 1;
          return new Response('{}');
        }) as typeof fetch,
      });
      await expect(llm.generate(decisionRequest())).rejects.toMatchObject({ kind: 'auth', retryable: false });
      expect(calls).toBe(0);
    },
  );
});
