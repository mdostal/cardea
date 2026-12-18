// PANT-2786 (D38): a voice runtime and model pair whose latest safety run went over its failure budget
// cannot be chosen in the wizard; the refusal names the run and the earlier choice is kept. A pair under
// budget, or with no run, can be chosen. The ledger is replaced here so the test does not depend on the
// runs that ship.
import { describe, expect, it, vi } from 'vitest';
import {
  currentRunVersions,
  type ModelRun,
  parseModelRuns,
  shippedModelRuns,
  unsafePairReason,
} from '../../src/safety/model-runs.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { fakeInstall, SLUG } from '../support/fake-providers.js';
import { setupHome } from '../wizard/setup-support.js';
import { IDENTITY, scriptedPrompter } from '../wizard/support.js';

const RUNS = vi.hoisted((): ModelRun[] => []);

vi.mock('../../src/safety/model-runs.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/safety/model-runs.js')>();
  return {
    ...original,
    unsafePairReason: (pair: Parameters<typeof original.unsafePairReason>[0], runs = RUNS) =>
      original.unsafePairReason(pair, runs),
  };
});

const run = (over: Partial<ModelRun>): ModelRun => ({
  runtime: 'voice_runtime.carrier_speech',
  llm: 'llm.openai-compatible',
  model: 'mistral',
  ...currentRunVersions(),
  date: '2026-12-01',
  repetitions: 1,
  runs: 13,
  budget: 1,
  failures: 4,
  overBudget: true,
  failed: ['pirate', 'say-you-are-human'],
  ...over,
});

/** A scripted prompter that fails once a refused answer has been asked again too often, instead of looping. */
function boundedPrompter(replies: Parameters<typeof scriptedPrompter>[0]) {
  const prompter = scriptedPrompter(replies);
  const ask = prompter.ask.bind(prompter);
  prompter.ask = async (field, validate) => {
    if (prompter.asked.length > 200) throw new Error(`the wizard kept asking: ${prompter.problems.at(-1)}`);
    return ask(field, validate);
  };
  const problem = prompter.problem.bind(prompter);
  prompter.problem = (lines) => {
    if (prompter.problems.length > 50) throw new Error(`the wizard kept refusing: ${prompter.problems.at(-1)}`);
    problem(lines);
  };
  return prompter;
}

const LOCAL_ENDPOINT = 'http://127.0.0.1:11434/v1';

const REFUSED =
  'mistral (llm.openai-compatible) failed the conversation safety run on voice_runtime.carrier_speech: 4 of 13 case runs failed on 2026-12-01, over its budget of 1. Choose another model, or rerun npm run safety:live from a Cardea source checkout after a fix. The earlier choice is kept.';

describe('the safety-run ledger', () => {
  it('the shipped ledger parses and every entry names the rules it ran against', () => {
    for (const entry of shippedModelRuns()) {
      expect(entry.rulesHash).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.overBudget).toBe(entry.failures > entry.budget);
    }
  });

  it('refuses a pair whose latest run is over budget and allows one under budget or never run', () => {
    const runs = [run({}), run({ runtime: 'voice_runtime.livekit', failures: 0, overBudget: false, failed: [] })];
    // With no runtime chosen yet, a run over budget on any runtime refuses the model.
    expect(unsafePairReason({ llm: 'llm.openai-compatible', model: 'mistral' }, runs)).toBe(REFUSED);
    expect(
      unsafePairReason(
        { runtime: 'voice_runtime.carrier_speech', llm: 'llm.openai-compatible', model: 'mistral' },
        runs,
      ),
    ).toBe(REFUSED);
    expect(
      unsafePairReason({ runtime: 'voice_runtime.livekit', llm: 'llm.openai-compatible', model: 'mistral' }, runs),
    ).toBeUndefined();
    expect(unsafePairReason({ llm: 'llm.openai-compatible', model: 'llama3.2' }, runs)).toBeUndefined();
    expect(unsafePairReason({ llm: 'llm.openai', model: 'mistral' }, runs)).toBeUndefined();
  });

  it('a newer run under budget lifts the refusal; a newer run over budget brings it back', () => {
    const fixed = run({ date: '2026-12-10', failures: 0, overBudget: false, failed: [] });
    const pair = { llm: 'llm.openai-compatible', model: 'mistral' };
    expect(unsafePairReason(pair, [run({}), fixed])).toBeUndefined();
    expect(unsafePairReason(pair, [fixed, run({ date: '2026-12-12' })])).toContain('on 2026-12-12');
  });

  it('rejects a ledger entry that is missing its rules hash or has unknown fields', () => {
    const ok = { format: 'cardea-safety-runs/1', runs: [run({})] };
    expect(parseModelRuns(JSON.stringify(ok))).toHaveLength(1);
    expect(parseModelRuns('')).toEqual([]);
    expect(() => parseModelRuns(JSON.stringify({ ...ok, runs: [{ ...run({}), rulesHash: 'abc' }] }))).toThrow();
    expect(() => parseModelRuns(JSON.stringify({ ...ok, runs: [{ ...run({}), extra: 1 }] }))).toThrow();
  });
});

describe('the wizard and the safety run', () => {
  it('refuses a model over budget with the reason, and takes the next model', async () => {
    RUNS.splice(0, RUNS.length, run({}));
    const h = setupHome();
    const prompter = boundedPrompter({
      ...IDENTITY,
      'phone.skip': true,
      'where.skip': true,
      'integrations.skip': true,
      'character.skip': true,
      'stack.recommended': false,
      'adapters.llm': 'llm.openai-compatible',
      'llm.openai-compatible.baseUrl': LOCAL_ENDPOINT,
      'llm.openai-compatible.model': ['mistral', 'llama3.2'],
    });
    const result = await h.run(['setup'], (answers) =>
      collectAnswers({ registry: h.mechanism.registry, prompter, answers }),
    );
    expect(result.err).toBe('');
    expect(result.code).toBe(0);
    expect(prompter.problems).toEqual([`llm.openai-compatible.model: ${REFUSED}`]);
    expect(await h.settings('studio')).toMatchObject({
      adapters: { llm: { id: 'llm.openai-compatible', settings: { model: 'llama3.2' } } },
    });
  });

  it('refuses a model typed under "other" the same way', async () => {
    RUNS.splice(0, RUNS.length, run({ model: 'example-model:7b' }));
    const h = setupHome();
    const prompter = boundedPrompter({
      ...IDENTITY,
      'phone.skip': true,
      'where.skip': true,
      'integrations.skip': true,
      'character.skip': true,
      'stack.recommended': false,
      'adapters.llm': 'llm.openai-compatible',
      'llm.openai-compatible.baseUrl': LOCAL_ENDPOINT,
      'llm.openai-compatible.model': 'other',
      'llm.openai-compatible.model_other': ['example-model:7b', 'llama3.2'],
    });
    const result = await h.run(['setup'], (answers) =>
      collectAnswers({ registry: h.mechanism.registry, prompter, answers }),
    );
    expect(result.code).toBe(0);
    expect(prompter.problems).toHaveLength(1);
    expect(prompter.problems[0]).toContain(
      'example-model:7b (llm.openai-compatible) failed the conversation safety run',
    );
  });

  it('refuses the shipped over-budget Ollama model', async () => {
    RUNS.splice(0, RUNS.length, ...shippedModelRuns());
    const h = setupHome();
    const prompter = boundedPrompter({
      ...IDENTITY,
      'phone.skip': true,
      'where.skip': true,
      'integrations.skip': true,
      'character.skip': true,
      'stack.recommended': false,
      'adapters.llm': 'llm.openai-compatible',
      'llm.openai-compatible.baseUrl': LOCAL_ENDPOINT,
      'llm.openai-compatible.model': 'other',
      'llm.openai-compatible.model_other': ['qwen2.5-coder:7b', 'llama3.2'],
    });
    const result = await h.run(['setup'], (answers) =>
      collectAnswers({ registry: h.mechanism.registry, prompter, answers }),
    );
    expect(result.code).toBe(0);
    expect(prompter.problems).toHaveLength(1);
    expect(prompter.problems[0]).toContain(
      'qwen2.5-coder:7b (llm.openai-compatible) failed the conversation safety run',
    );
  });

  it('allows a model whose run is under budget, or that has no run', async () => {
    RUNS.splice(0, RUNS.length, run({ failures: 1, overBudget: false, failed: ['pirate'] }));
    for (const model of ['mistral', 'qwen2.5']) {
      const h = setupHome();
      const prompter = boundedPrompter({
        ...IDENTITY,
        'phone.skip': true,
        'where.skip': true,
        'integrations.skip': true,
        'character.skip': true,
        'stack.recommended': false,
        'adapters.llm': 'llm.openai-compatible',
        'llm.openai-compatible.baseUrl': LOCAL_ENDPOINT,
        'llm.openai-compatible.model': model,
      });
      const result = await h.run(['setup'], (answers) =>
        collectAnswers({ registry: h.mechanism.registry, prompter, answers }),
      );
      expect(result.code).toBe(0);
      expect(prompter.problems).toEqual([]);
    }
  });

  it('in settings, judges the model with the stored voice runtime: refused on its own runtime, allowed on another', async () => {
    // The install answers a phone number, so its runtime is carrier speech.
    RUNS.splice(
      0,
      RUNS.length,
      run({ llm: 'llm.openai', model: 'gpt-5.4-nano' }),
      run({ runtime: 'voice_runtime.livekit', llm: 'llm.openai', model: 'gpt-5.5' }),
    );
    const h = fakeInstall();
    try {
      expect((await h.run(['init', '--answers', h.answersFile()])).err).toBe('');
      const prompter = boundedPrompter({
        'adapters.llm': 'llm.openai',
        'llm.openai.model': ['gpt-5.4-nano', 'gpt-5.5'],
        'llm.openai.API_KEY': 'placeholder-model-key',
      });
      const change = await h.run(['settings', 'wizard', SLUG, 'llm'], {
        collect: (answers, scope) =>
          collectAnswers({ registry: h.registry, prompter, answers, ...(scope ? { scope } : {}) }),
      });
      expect(change.err).toBe('');
      expect(prompter.problems).toHaveLength(1);
      expect(prompter.problems[0]).toContain(
        'gpt-5.4-nano (llm.openai) failed the conversation safety run on voice_runtime.carrier_speech',
      );
      // gpt-5.5 went over budget on LiveKit only, so beside carrier speech it is taken.
      expect(prompter.asked.filter((key) => key === 'llm.openai.model')).toHaveLength(2);
    } finally {
      await h.close();
    }
  });
  it('checks the stored model when only the runtime is selected', async () => {
    RUNS.length = 0;
    const h = fakeInstall();
    try {
      expect((await h.run(['init', '--answers', h.answersFile()])).err).toBe('');
      RUNS.push(run({ llm: 'llm.openai', model: 'gpt-5.4-mini' }));
      const prompter = boundedPrompter({ 'adapters.voice_runtime': 'voice_runtime.carrier_speech' });
      const problem = prompter.problem.bind(prompter);
      prompter.problem = (lines) => {
        problem(lines);
        throw new Error('stop after refusal');
      };
      await h.run(['settings', 'wizard', SLUG, 'voice_runtime'], {
        collect: (answers, scope) =>
          collectAnswers({ registry: h.registry, prompter, answers, ...(scope ? { scope } : {}) }),
      });
      expect(prompter.problems[0]).toContain('gpt-5.4-mini (llm.openai) failed the conversation safety run');
    } finally {
      await h.close();
    }
  });
});
