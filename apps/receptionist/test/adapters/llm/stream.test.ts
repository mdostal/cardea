// PANT-4120: a Gemini answer is passed on while it is written, through the real provider package; what `generate`
// returns, and how it fails, stays what it was. No network: the answer is a played server-sent stream.
import { LlmError, Secret, type TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createAiSdkLlm } from '../../../src/adapters/llm/ai-sdk.js';
import type { LlmProviderId } from '../../../src/adapters/llm/models.js';
import { decisionRequest } from '../../support/mock-model.js';

const chunk = (text: string, end?: string) =>
  `data: ${JSON.stringify({
    candidates: [{ content: { parts: [{ text }], role: 'model' }, ...(end ? { finishReason: end } : {}), index: 0 }],
    usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30, totalTokenCount: 150 },
    modelVersion: 'gemini-test-001',
  })}\n\n`;

const PIECES = ['{"action":null,"say":"Thanks, ', 'Riley. Which ', 'company?","fac', 'ts":{"name":"Riley"}}'];

function google(send: (write: (text: string) => void, init: RequestInit) => Promise<void>, status = 200) {
  const urls: string[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    urls.push(String(url));
    if (status !== 200) return new Response('{"error":{"message":"no"}}', { status });
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          await send((text) => controller.enqueue(new TextEncoder().encode(text)), init ?? {});
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    });
    return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  const llm = createAiSdkLlm({
    providerId: 'google',
    model: 'gemini-test',
    apiKey: Secret.of('cardea-sentinel-key-0000'),
    fetchImpl,
  });
  const told: Record<string, unknown>[] = [];
  const ask = (more: Partial<Parameters<typeof decisionRequest>[0]> = {}) =>
    llm.generate<TurnDecision>(decisionRequest({ onPartial: (soFar) => void told.push({ ...soFar }), ...more }));
  return { ask, told, urls, llm };
}

describe('a Gemini answer while it is written', () => {
  it('is passed on bit by bit, then returned whole with its usage', async () => {
    let atThird = 0;
    const g = google(async (write) => {
      for (const [i, piece] of PIECES.entries()) {
        write(chunk(piece, i === PIECES.length - 1 ? 'STOP' : undefined));
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (i === 2) atThird = g.told.length;
      }
    });
    const answer = await g.ask();
    expect(g.urls[0]).toContain('streamGenerateContent');
    expect(atThird).toBeGreaterThan(0);
    expect(g.told[0]).toEqual({ action: null, say: 'Thanks, ' });
    expect(g.told.at(-1)).toEqual({ action: null, say: 'Thanks, Riley. Which company?', facts: { name: 'Riley' } });
    expect(answer).toMatchObject({
      value: { say: 'Thanks, Riley. Which company?', facts: { name: 'Riley' } },
      usage: { inputTokens: 120, outputTokens: 30 },
      finishReason: 'stop',
    });
  });

  it.each([
    ['a stream that breaks', 200, { kind: 'unavailable' }],
    ['a busy provider', 429, { kind: 'rate_limit' }],
    ['a refused key', 401, { kind: 'auth' }],
  ])('%s fails as a whole answer does, with no word of the provider', async (_, status, want) => {
    const g = google(async (write) => {
      write(chunk(PIECES[0] as string));
      await new Promise((resolve) => setTimeout(resolve, 5));
      throw new TypeError('terminated');
    }, status);
    const failed = await g.ask().catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(LlmError);
    expect(failed).toMatchObject(want);
  });

  it('half an answer is an invalid one', async () => {
    const g = google(async (write) => write(chunk(PIECES[0] as string, 'STOP')));
    await expect(g.ask()).rejects.toMatchObject({ kind: 'invalid_output' });
  });

  it('a cancelled call stops the stream, tells no more, and fails as cancelled', async () => {
    const stop = new AbortController();
    let cut = false;
    const g = google(async (write, init) => {
      write(chunk(PIECES[0] as string));
      await new Promise<void>((resolve) => init.signal?.addEventListener('abort', () => resolve(), { once: true }));
      cut = true;
      throw init.signal?.reason;
    });
    const failed = g.ask({ signal: stop.signal }).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const before = g.told.length;
    stop.abort();
    expect(await failed).toMatchObject({ kind: 'timeout', retryable: false });
    expect(cut).toBe(true);
    expect(g.told).toHaveLength(before);
  });

  it('an answer that takes too long is a timeout', async () => {
    const g = google(async (write, init) => {
      write(chunk(PIECES[0] as string));
      await new Promise<void>((resolve) => init.signal?.addEventListener('abort', () => resolve(), { once: true }));
      throw init.signal?.reason;
    });
    await expect(g.ask({ timeoutMs: 40 })).rejects.toMatchObject({ kind: 'timeout', retryable: true });
  });

  it('is asked for in one piece when nobody listens, and by every other provider', async () => {
    const g = google(async () => {}, 503);
    await g.ask({ onPartial: undefined }).catch(() => {});
    expect(g.urls[0]).not.toContain('stream');
    expect(g.llm.streams).toBe(true);
    for (const providerId of ['openai', 'anthropic', 'openai-compatible'] as LlmProviderId[])
      expect(
        createAiSdkLlm({ providerId, model: 'm', apiKey: Secret.of('k'), baseUrl: 'http://127.0.0.1:1/v1' }).streams,
      ).toBeUndefined();
  });
});
