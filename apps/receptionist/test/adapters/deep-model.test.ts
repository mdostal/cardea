// PANT-3537: which model thinks behind the talking one, and what it costs.
import { describe, expect, it } from 'vitest';
import { costOfCall, deepModelOf, deepModelsOf, defaultDeepModel, namedModel } from '../../src/adapters/llm/deep.js';

const front = { adapter: 'llm.google', model: 'gemini-3.6-flash' };

describe('PANT-3537 the deep thinker', () => {
  it('is the stronger model of the same company when nothing was chosen', () => {
    expect(deepModelOf({}, front)).toEqual({ adapter: 'llm.google', model: 'gemini-4-carbon' });
    expect(defaultDeepModel({ adapter: 'llm.anthropic', model: 'claude-haiku-5-5' })).toBe('claude-opus-5-5');
  });

  it('is absent for a front that is the strongest itself, a server of your own, and "quick"', () => {
    expect(deepModelOf({}, { ...front, model: 'gemini-4-carbon' })).toBeUndefined();
    expect(deepModelOf({}, { adapter: 'llm.openai-compatible', model: 'llama3.2' })).toBeUndefined();
    expect(deepModelOf({ mode: 'quick', model: 'gemini-4-argon' }, front)).toBeUndefined();
  });

  it('may be another model, or one of another company', () => {
    expect(deepModelOf({ model: 'gemini-4-helium' }, front)?.model).toBe('gemini-4-helium');
    expect(deepModelOf({ model: 'llm.anthropic/claude-opus-5-5' }, front)).toEqual({
      adapter: 'llm.anthropic',
      model: 'claude-opus-5-5',
    });
    expect(namedModel('org/model', 'llm.openai-compatible').adapter).toBe('llm.openai-compatible');
  });

  it('every model offered has a price', () => {
    for (const adapter of ['llm.google', 'llm.anthropic', 'llm.openai'])
      for (const model of deepModelsOf(adapter))
        expect(costOfCall({ adapter, model }, 'deep'), model).toBeGreaterThan(0);
    expect(costOfCall({ adapter: 'llm.google', model: 'unknown-1' }, 'deep')).toBeNull();
  });
});
