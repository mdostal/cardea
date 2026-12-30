// S11.10 (s11-where-it-runs): a local OpenAI-compatible model endpoint chosen for the conversation
// model. A check call passes and conversations use it; a slow endpoint gets a latency warning for
// calls, from the check and from the phone path at start. The endpoint is a stubbed `fetch` on a
// loopback address: nothing reaches a network or a model server.
import type { LlmAdapter, Scope } from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CALL_LATENCY_LIMIT_MS, checkLocalModel, warmForCalls } from '../../src/adapters/llm/latency.js';
import { openaiCompatibleLlm } from '../../src/adapters/llm/openai-compatible.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import { whereHome } from '../settings/where-harness.js';
import { decisionRequest, MOCK_DECISION } from '../support/mock-model.js';
import { request } from '../wizard/setup-support.js';

const ADDRESS = 'http://127.0.0.1:11434/v1';
const never = new AbortController().signal;

/** A chat completion as an OpenAI-compatible server answers. */
function completion(content: string): Response {
  return Response.json({
    id: 'chatcmpl-1',
    object: 'chat.completion',
    created: 0,
    model: 'llama3.2',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
}

/** Stubs `fetch` with a local server that answers every call; records where each one went. */
function localServer(content = JSON.stringify(MOCK_DECISION)) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) });
    return completion(content);
  });
  return calls;
}

/** A clock that moves `step` ms each time it is read after the first call is timed. */
function clock(step: number) {
  let t = 0;
  return () => {
    const now = t;
    t += step;
    return now;
  };
}

const noSecrets = { secrets: { get: async () => undefined } } as unknown as Scope;

/** The adapter as setup builds it from settings: a local model at the loopback address, no key. */
async function localModel(): Promise<LlmAdapter> {
  return (await openaiCompatibleLlm.create(noSecrets, { model: 'llama3.2', baseUrl: ADDRESS })) as LlmAdapter;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('S11.10 a local OpenAI-compatible model', () => {
  it('passes a check call and answers conversations from the local endpoint', async () => {
    const calls = localServer();
    const llm = await localModel();

    // The check call: one call loads the model, one more is timed; both to the local endpoint.
    const check = await checkLocalModel(llm, { signal: never, now: clock(300) });
    expect(check).toEqual({ checked: true, latencyMs: 300, slow: false });
    expect(calls.map((call) => call.url)).toEqual([`${ADDRESS}/chat/completions`, `${ADDRESS}/chat/completions`]);
    expect(calls[0]?.body).toMatchObject({ model: 'llama3.2', max_tokens: 1 });

    // A conversation turn goes to the same endpoint and model, and its answer is the decision.
    const reply = await llm.generate(decisionRequest());
    expect(reply).toMatchObject({ value: MOCK_DECISION, model: 'llama3.2' });
    expect(calls.at(-1)).toMatchObject({ url: `${ADDRESS}/chat/completions`, body: { model: 'llama3.2' } });
  });

  it('a slow endpoint gets a latency warning for calls, at the check and at start', async () => {
    localServer();
    const llm = await localModel();
    const slow = CALL_LATENCY_LIMIT_MS + 900;
    const check = await checkLocalModel(llm, { signal: never, now: clock(slow) });
    expect(check).toEqual({ checked: true, latencyMs: slow, slow: true });

    // The phone path at start: the same check, and the warning in the log.
    const warned: { fields: Record<string, unknown>; message: string }[] = [];
    await warmForCalls(llm, {
      receptionist: 'studio',
      signal: never,
      now: clock(slow),
      warn: (fields, message) => warned.push({ fields, message }),
    });
    expect(warned).toEqual([
      {
        fields: { receptionist: 'studio', latency_ms: slow },
        message: expect.stringContaining(`live calls need under ${CALL_LATENCY_LIMIT_MS} ms`),
      },
    ]);
    // A fast one says nothing.
    const quiet: string[] = [];
    await warmForCalls(llm, {
      receptionist: 'studio',
      signal: never,
      now: clock(200),
      warn: (_fields, message) => quiet.push(message),
    });
    expect(quiet).toEqual([]);
  });

  it('a hosted model is not timed', async () => {
    const hosted = { id: 'llm.google', model: 'gemini', generate: async () => ({}) } as never;
    await expect(checkLocalModel(hosted)).resolves.toEqual({ checked: false, reason: 'hosted' });
  });

  it('chosen in the wizard: "local" defaults to the endpoint, setup runs the check call, and the operation repeats it', async () => {
    localServer();
    const h = whereHome({ deps: { now: clock(2_000) } });
    const made = await h.services.initInstance(
      h.home,
      request({
        slug: 'studio',
        brand: 'Example Studio',
        blurb: 'Design consulting.',
        'recording.audio_default': false,
        'where.models': 'local',
        'llm.openai-compatible.model': 'llama3.2',
      }),
    );
    expect(made).toMatchObject({ ok: true });
    expect(await h.settings('studio')).toMatchObject({
      adapters: { llm: { id: 'llm.openai-compatible', settings: { baseUrl: 'http://localhost:11434/v1' } } },
    });
    expect(made.ok && made.where?.join('\n')).toContain('model: The local model took 2000 ms');

    const ctx = createOperationContext({ home: h.home, via: 'cli', services: h.services });
    await expect(operations.invoke(ctx, 'where.model.check', { slug: 'studio' })).resolves.toMatchObject({
      receptionist: 'studio',
      adapter: 'llm.openai-compatible',
      result: 'slow',
      latency_ms: 2_000,
      limit_ms: CALL_LATENCY_LIMIT_MS,
    });
  });

  it('an unreachable endpoint fails the check in plain words, never by the adapter id (PANT-4166)', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    const h = whereHome();
    const made = await h.services.initInstance(
      h.home,
      request({
        slug: 'studio',
        brand: 'Example Studio',
        blurb: 'Design consulting.',
        'recording.audio_default': false,
        'where.models': 'local',
        'llm.openai-compatible.model': 'llama3.2',
      }),
    );
    expect(made).toMatchObject({ ok: true });
    const where = made.ok ? (made.where?.join('\n') ?? '') : '';
    expect(where).toContain(
      'model: the check call failed (A model on your own computer: the provider could not be reached)',
    );
    expect(where).not.toContain('llm.');

    const ctx = createOperationContext({ home: h.home, via: 'cli', services: h.services });
    const out = await operations.invoke(ctx, 'where.model.check', { slug: 'studio' });
    expect(out).toMatchObject({ adapter: 'llm.openai-compatible', result: 'failed' });
    expect(JSON.stringify((out as { lines: string[] }).lines)).not.toContain('llm.');
  });
});
