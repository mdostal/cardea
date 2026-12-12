import type { LlmAdapter } from '@cardea/conversation';
import type { AdapterUnderTest } from '@cardea/conversation/testing';
import * as vitest from 'vitest';
import { describe, expect, it } from 'vitest';
import { LLM_PROVIDERS, llmConformance, mockLlm } from '../../support/mock-model.js';

const underTest = (providerId: (typeof LLM_PROVIDERS)[number]): AdapterUnderTest => ({
  id: `llm.${providerId}`,
  create: async () => mockLlm(providerId).adapter,
});

// The suite, run for real against each adapter on a mock model.
for (const providerId of LLM_PROVIDERS) llmConformance(underTest(providerId), vitest);

interface Recorded {
  name: string;
  tests: Array<{ name: string; fn: () => unknown }>;
  children: Recorded[];
}

/** A harness that records the describe tree with vitest's own `expect`, then runs it and reports each failure's describe. */
function recordingHarness() {
  const root: Recorded = { name: '', tests: [], children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1] as Recorded;
  const harness = {
    describe(name: string, fn: () => void) {
      const child: Recorded = { name, tests: [], children: [] };
      top().children.push(child);
      stack.push(child);
      try {
        fn();
      } finally {
        stack.pop();
      }
    },
    it(name: string, fn: () => unknown) {
      top().tests.push({ name, fn });
    },
    expect,
  };
  const run = async (suite: Recorded = root): Promise<Array<{ describe: string; test: string; failed: boolean }>> => {
    const results = [];
    for (const test of suite.tests) {
      let failed = false;
      try {
        await test.fn();
      } catch {
        failed = true;
      }
      results.push({ describe: suite.name, test: test.name, failed });
    }
    for (const child of suite.children) results.push(...(await run(child)));
    return results;
  };
  return { harness, root, run };
}

describe('llm conformance', () => {
  it('one suite runs against four adapters', async () => {
    const { harness, root, run } = recordingHarness();
    const adapters = LLM_PROVIDERS.map(underTest);
    // A deliberately broken adapter: its model answers text that is not a decision.
    const broken: AdapterUnderTest = {
      id: 'llm.broken',
      create: async (): Promise<LlmAdapter> => ({ ...mockLlm('openai', 'I am not JSON').adapter, id: 'llm.broken' }),
    };
    for (const adapter of [...adapters, broken]) llmConformance(adapter, harness);

    expect(root.children.map((suite) => suite.name)).toEqual([
      'llm conformance: llm.openai',
      'llm conformance: llm.anthropic',
      'llm conformance: llm.google',
      'llm conformance: llm.openai-compatible',
      'llm conformance: llm.broken',
    ]);
    // One suite: every run holds the same tests.
    const names = root.children.map((suite) => suite.tests.map((test) => test.name));
    for (const tests of names) expect(tests).toEqual(names[0]);

    const results = await run();
    const failed = results.filter((result) => result.failed);
    expect(failed.length).toBeGreaterThan(0);
    expect(new Set(failed.map((result) => result.describe))).toEqual(new Set(['llm conformance: llm.broken']));
    expect(failed.map((result) => result.test)).toEqual(['returns the decision parsed against the schema, with usage']);
  });
});
