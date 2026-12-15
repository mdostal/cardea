// M6.53: Given each embeddings adapter (`embeddings.google`, `embeddings.openai`,
// `embeddings.openai-compatible`), when the shared conformance suite runs against its fake server,
// it passes. No network: every request is handled by an in-process stub `fetch`.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import {
  createAiSdkEmbeddings,
  type EmbeddingsProviderId,
  googleEmbeddings,
  openaiCompatibleEmbeddings,
  openaiEmbeddings,
} from '../../../src/adapters/embeddings/index.js';
import { type EmbeddingsAdapter, EmbeddingsError } from '../../../src/contracts/embeddings.js';

/** Deterministic 4-dim vector from text so the fake server is repeatable and offline. */
function fakeVector(text: string): number[] {
  let a = 0;
  let b = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a += code;
    b += code * (i + 1);
  }
  return [1, (a % 97) / 100, (b % 89) / 100, text.length / 100];
}

function makeFakeFetch(
  providerId: EmbeddingsProviderId,
  mode: 'ok' | 'http500' | 'http401' | 'network' | 'bad_count',
): typeof fetch {
  return async (_input, init) => {
    if (init?.signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }
    if (mode === 'network') throw new TypeError('fetch failed');
    if (mode === 'http500') {
      return new Response(JSON.stringify({ error: { message: 'SECRET_PROVIDER_TEXT_500' } }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (mode === 'http401') {
      return new Response(JSON.stringify({ error: { message: 'SECRET_PROVIDER_TEXT_401' } }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    }

    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (providerId === 'google') {
      // Google AI SDK sends either batchEmbedContents (`requests`) or embedContent (`content`).
      const requests = Array.isArray(body.requests)
        ? (body.requests as Array<{ content?: { parts?: Array<{ text?: string }> } }>)
        : [{ content: body.content as { parts?: Array<{ text?: string }> } | undefined }];
      const texts = requests.map((r) => r.content?.parts?.map((p) => p.text ?? '').join('') ?? '');
      const vectors = (mode === 'bad_count' ? texts.slice(0, 0) : texts).map((t) => ({ values: fakeVector(t) }));
      const payload = Array.isArray(body.requests)
        ? { embeddings: vectors }
        : { embedding: vectors[0] ?? { values: [] } };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    // OpenAI and OpenAI-compatible use `/embeddings` with `input: string | string[]`.
    const inputs = Array.isArray(body.input) ? (body.input as string[]) : [String(body.input ?? '')];
    const items = (mode === 'bad_count' ? inputs.slice(0, 0) : inputs).map((t, index) => ({
      object: 'embedding',
      index,
      embedding: fakeVector(t),
    }));
    return new Response(
      JSON.stringify({
        object: 'list',
        data: items,
        model: String(body.model ?? 'test-model'),
        usage: { prompt_tokens: inputs.length * 4, total_tokens: inputs.length * 4 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
}

interface AdapterCase {
  providerId: EmbeddingsProviderId;
  adapterId: string;
  model: string;
  baseUrl?: string;
  keyRequired: boolean;
  descriptor: typeof googleEmbeddings | typeof openaiEmbeddings | typeof openaiCompatibleEmbeddings;
}

const CASES: readonly AdapterCase[] = [
  {
    providerId: 'google',
    adapterId: 'embeddings.google',
    model: 'text-embedding-004',
    keyRequired: true,
    descriptor: googleEmbeddings,
  },
  {
    providerId: 'openai',
    adapterId: 'embeddings.openai',
    model: 'text-embedding-3-small',
    keyRequired: true,
    descriptor: openaiEmbeddings,
  },
  {
    providerId: 'openai-compatible',
    adapterId: 'embeddings.openai-compatible',
    model: 'nomic-embed-text',
    baseUrl: 'http://localhost:11434/v1',
    keyRequired: false,
    descriptor: openaiCompatibleEmbeddings,
  },
];

function buildAdapter(c: AdapterCase, mode: 'ok' | 'http500' | 'http401' | 'network' | 'bad_count'): EmbeddingsAdapter {
  return createAiSdkEmbeddings({
    providerId: c.providerId,
    model: c.model,
    ...(c.keyRequired ? { apiKey: Secret.of('test-key-not-real') } : {}),
    ...(c.baseUrl ? { baseUrl: c.baseUrl } : {}),
    fetchImpl: makeFakeFetch(c.providerId, mode),
  });
}

describe('M6.53 embeddings adapter conformance', () => {
  for (const c of CASES) {
    describe(c.adapterId, () => {
      it('embeds one or many texts into finite Float32Array vectors of consistent length', async () => {
        const adapter = buildAdapter(c, 'ok');
        expect(adapter.id).toBe(c.adapterId);
        expect(adapter.model).toBe(`${c.adapterId}:${c.model}`);

        const empty = await adapter.embed({ texts: [] });
        expect(empty.vectors).toEqual([]);
        expect(empty.dimensions).toBe(0);

        const res = await adapter.embed({ texts: ['printer proof', 'test print'] });
        expect(res.vectors).toHaveLength(2);
        expect(res.dimensions).toBe(4);
        expect(res.model).toBe(`${c.adapterId}:${c.model}`);
        for (const vec of res.vectors) {
          expect(vec).toBeInstanceOf(Float32Array);
          expect(vec.length).toBe(4);
          for (const v of vec) expect(Number.isFinite(v)).toBe(true);
        }
      });

      it('maps HTTP errors to EmbeddingsError without leaking provider error text', async () => {
        const err500 = await buildAdapter(c, 'http500')
          .embed({ texts: ['hello'] })
          .catch((e) => e);
        expect(err500).toBeInstanceOf(EmbeddingsError);
        expect((err500 as EmbeddingsError).code).toBe('http');
        expect((err500 as EmbeddingsError).status).toBe(500);
        expect((err500 as EmbeddingsError).retryable).toBe(true);
        expect((err500 as EmbeddingsError).message).not.toContain('SECRET_PROVIDER_TEXT_500');

        const err401 = await buildAdapter(c, 'http401')
          .embed({ texts: ['hello'] })
          .catch((e) => e);
        expect(err401).toBeInstanceOf(EmbeddingsError);
        expect((err401 as EmbeddingsError).code).toBe('http');
        expect((err401 as EmbeddingsError).status).toBe(401);
        expect((err401 as EmbeddingsError).retryable).toBe(false);
        expect((err401 as EmbeddingsError).message).not.toContain('SECRET_PROVIDER_TEXT_401');
      });

      it('maps network failures and aborted signals cleanly', async () => {
        const netErr = await buildAdapter(c, 'network')
          .embed({ texts: ['hello'] })
          .catch((e) => e);
        expect(netErr).toBeInstanceOf(EmbeddingsError);
        expect((netErr as EmbeddingsError).code).toBe('network');
        expect((netErr as EmbeddingsError).retryable).toBe(true);

        const ac = new AbortController();
        ac.abort();
        const abortErr = await buildAdapter(c, 'ok')
          .embed({ texts: ['hello'], signal: ac.signal })
          .catch((e) => e);
        expect(abortErr).toBeInstanceOf(EmbeddingsError);
        expect((abortErr as EmbeddingsError).code).toBe('aborted');
      });

      it('rejects with no_key when a required key is missing', async () => {
        if (!c.keyRequired) return;
        const adapter = createAiSdkEmbeddings({
          providerId: c.providerId,
          model: c.model,
          fetchImpl: makeFakeFetch(c.providerId, 'ok'),
        });
        const err = await adapter.embed({ texts: ['hello'] }).catch((e) => e);
        expect(err).toBeInstanceOf(EmbeddingsError);
        expect((err as EmbeddingsError).code).toBe('no_key');
        expect((err as EmbeddingsError).retryable).toBe(false);
      });

      it('has a valid descriptor with offline doctor', async () => {
        expect(c.descriptor.id).toBe(c.adapterId);
        expect(c.descriptor.capability).toBe('embeddings');
        const withKey = await c.descriptor.doctor({
          scopeId: 'studio',
          displayName: 'Studio',
          dir: '/tmp',
          env: () => undefined,
          hasSecret: async () => true,
        });
        expect(withKey[0]?.level).toBe('ok');

        const withoutKey = await c.descriptor.doctor({
          scopeId: 'studio',
          displayName: 'Studio',
          dir: '/tmp',
          env: () => undefined,
          hasSecret: async () => false,
        });
        expect(withoutKey[0]?.level).toBe(c.keyRequired ? 'fail' : 'note');
      });
    });
  }
});
