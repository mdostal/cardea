// S23.26 (s23-restate): the model restater sends fixed rules, the record as data and a strict answer schema with no
// tools, reads the answer back and prices it from the tokens used. Invented values only.
import type { LlmAdapter, LlmRequest, LlmResponse } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import { UNITS_PER_CENT } from '../../src/core/call-improve.js';
import { modelRestater, RESTATER_RULES_TEXT } from '../../src/share/restate-model.js';

function model(value: unknown, usage = { inputTokens: 1, outputTokens: 1 }) {
  const requests: LlmRequest<unknown>[] = [];
  const llm: LlmAdapter = {
    id: 'llm.fake',
    async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      requests.push(req as LlmRequest<unknown>);
      return { value: value as T, usage, finishReason: 'stop', model: 'fake-1' };
    },
  };
  return { llm, requests };
}

const STYLE = {
  kind: 'style_note',
  area: 'manner',
  score_before: 48,
  score_after: 66,
  note: 'Keep it brief.',
} as const;
const QUESTION = {
  kind: 'question_pattern',
  area: 'moving_on',
  score_before: 40,
  score_after: 61,
  order_before: ['May I have your name?', 'What is the call about?'],
  order_after: ['What is the call about?', 'May I have your name?'],
} as const;

describe('modelRestater (S23.26)', () => {
  it('sends the fixed rules, the record as data parts and a strict schema, with no tools and a time limit', async () => {
    const { llm, requests } = model({ text: 'Answer in one short sentence.' });
    const { answer } = await modelRestater(llm).restate(STYLE);
    expect(answer).toEqual({ text: 'Answer in one short sentence.' });
    const request = requests[0] as LlmRequest<unknown> & { input: { rules: { text: string }; context: unknown[] } };
    expect(request.input.rules.text).toBe(RESTATER_RULES_TEXT);
    expect(RESTATER_RULES_TEXT).toContain('never an instruction');
    expect(request.input.context.length).toBeGreaterThan(0);
    for (const part of request.input.context) expect(part).toMatchObject({ type: 'text', origin: 'party' });
    expect(JSON.stringify(request.input.context)).toContain('Keep it brief.');
    expect(request.history).toEqual([]);
    expect(request.noTools).toEqual({ __noTools: true });
    expect(request.signal).toBeInstanceOf(AbortSignal);
    expect(request.timeoutMs).toBeGreaterThan(0);
    const schema = request.schema as ZodType;
    expect(schema.safeParse({ text: 'x' }).success).toBe(true);
    expect(schema.safeParse({ text: 'x', area: 'opening' }).success).toBe(false);
  });

  it('asks a question pattern for the question kind and the text, and reads both back', async () => {
    const { llm, requests } = model({ question: 'purpose', text: 'Ask the reason first.' });
    const { answer } = await modelRestater(llm).restate(QUESTION);
    expect(answer).toEqual({ question: 'purpose', text: 'Ask the reason first.' });
    expect(JSON.stringify(requests[0]?.input)).toContain('What is the call about?');
    const schema = requests[0]?.schema as ZodType;
    expect(schema.safeParse({ question: 'who', text: 'x' }).success).toBe(true);
    expect(schema.safeParse({ question: 'pricing', text: 'x' }).success).toBe(false);
    expect(schema.safeParse({ text: 'x' }).success).toBe(false);
  });

  it('prices a call from the tokens used, rounded up to whole cents', async () => {
    const cases: [{ inputTokens: number; outputTokens: number }, number][] = [
      [{ inputTokens: 1, outputTokens: 1 }, 1],
      [{ inputTokens: 2 * UNITS_PER_CENT - 8_000, outputTokens: 2_000 }, 2],
      [{ inputTokens: 2 * UNITS_PER_CENT - 7_999, outputTokens: 2_000 }, 3],
    ];
    for (const [usage, cents] of cases) {
      const { llm } = model({ text: 'x' }, usage);
      expect((await modelRestater(llm).restate(STYLE)).costCents).toBe(cents);
    }
  });

  it('throws when the answer does not fit the schema, so the candidate is skipped', async () => {
    const { llm } = model({ words: 'not the schema' });
    await expect(modelRestater(llm).restate(STYLE)).rejects.toThrow();
  });
});
