// PANT-2543: the schema each provider is really sent must let a model record the caller's answers.
// Claude's structured output has no open objects, so a record of facts reached it as an object that
// can hold nothing: no answer was ever recorded and no caller was ever put through.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createAiSdkLlm } from '../../../src/adapters/llm/ai-sdk.js';
import { TranslationOutputSchema } from '../../../src/adapters/translation/llm/adapter.js';
import { SummarySchema } from '../../../src/calls/summary.js';
import { decisionRequest, LLM_PROVIDERS } from '../../support/mock-model.js';
import { runScriptedConversation } from '../../support/scripted-conversation.js';

type Json = { [key: string]: unknown };

/** An adapter of the real provider package over a `fetch` that keeps each body and answers with an error. */
function wired(providerId: (typeof LLM_PROVIDERS)[number]) {
  const bodies: Json[] = [];
  const llm = createAiSdkLlm({
    providerId,
    model: 'a-model',
    apiKey: Secret.of('cardea-sentinel-key-0000'),
    baseUrl: 'http://127.0.0.1:11434/v1',
    fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response('{"error":{"message":"stubbed"}}', { status: 503 });
    }) as typeof fetch,
  });
  return { bodies, llm };
}

/** Every object in a JSON value, with the path to it. */
function objects(value: unknown, path = '$'): [string, Json][] {
  if (typeof value !== 'object' || value === null) return [];
  const own: [string, Json][] = Array.isArray(value) ? [] : [[path, value as Json]];
  return [...own, ...Object.entries(value).flatMap(([key, child]) => objects(child, `${path}.${key}`))];
}

/** Schemas in the body that only `{}` can satisfy. */
const holdNothing = (body: unknown): string[] =>
  objects(body)
    .filter(([, o]) => o.type === 'object' && o.additionalProperties === false)
    .filter(([, o]) => Object.keys((o.properties as Json | undefined) ?? {}).length === 0)
    .map(([path]) => path);

async function decisionBody(providerId: (typeof LLM_PROVIDERS)[number]): Promise<Json> {
  const { bodies, llm } = wired(providerId);
  await runScriptedConversation(
    { name: 'wire', caller: ['Hello.'], model: [], expect: { outcome: 'message_taken' } },
    { llm },
  );
  const body = bodies[0];
  if (body === undefined) throw new Error('nothing was sent');
  return body;
}

describe('the decision schema on the wire', () => {
  it.each(LLM_PROVIDERS)('%s is asked for an answer to every screening question', async (providerId) => {
    const body = await decisionBody(providerId);
    const facts = objects(body).find(([path]) => path.endsWith('.properties.facts'))?.[1];
    expect(Object.keys((facts?.properties as Json | undefined) ?? {})).toEqual(['name', 'company', 'reason']);
    expect(facts?.required).toEqual(['name', 'company', 'reason']);
    expect(holdNothing(body)).toEqual([]);
  });

  it.each([
    ['the summary', SummarySchema],
    ['the translation', TranslationOutputSchema],
  ])('%s sent to Claude has no object that can hold nothing', async (_name, schema) => {
    const { bodies, llm } = wired('anthropic');
    await expect(llm.generate({ ...decisionRequest(), schema } as never)).rejects.toThrow();
    expect(bodies).toHaveLength(1);
    expect(holdNothing(bodies[0])).toEqual([]);
  });
});
