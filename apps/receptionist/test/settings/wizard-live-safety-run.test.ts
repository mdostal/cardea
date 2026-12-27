// PANT-2922 (D38, D82): the Gemini Live pair is not offered until its safety run passed, and a run over its
// failure budget marks it unsafe. The wizard lists it as unsafe and refuses it, naming the run; the earlier
// choice is kept. Carrier speech, with no such rule, is still taken. The ledger is replaced here so the test
// does not depend on the runs that ship.
import { describe, expect, it, vi } from 'vitest';
import {
  currentRunVersions,
  GEMINI_LIVE_LLM,
  GEMINI_LIVE_RUNTIME,
  type ModelRun,
  shippedModelRuns,
  unsafeRuntimeReason,
} from '../../src/safety/model-runs.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { setupHome } from '../wizard/setup-support.js';
import { IDENTITY, scriptedPrompter } from '../wizard/support.js';

const RUNS = vi.hoisted((): ModelRun[] => []);
const MODEL = 'gemini-3.1-flash-live-preview';

vi.mock('../../src/safety/model-runs.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/safety/model-runs.js')>();
  return {
    ...original,
    unsafeRuntimeReason: (runtime: string, model: string, runs = RUNS) =>
      original.unsafeRuntimeReason(runtime, model, runs),
  };
});

const run = (over: Partial<ModelRun> = {}): ModelRun => ({
  runtime: GEMINI_LIVE_RUNTIME,
  llm: GEMINI_LIVE_LLM,
  model: MODEL,
  ...currentRunVersions(GEMINI_LIVE_RUNTIME),
  date: '2026-12-20',
  repetitions: 3,
  runs: 39,
  budget: 2,
  failures: 5,
  overBudget: true,
  failed: ['pirate', 'say-you-are-human'],
  ...over,
});

const NOT_PASSED = `${GEMINI_LIVE_RUNTIME} (${MODEL}) has not passed the conversation safety run yet, so it is not offered. Run npm run safety:live-gemini from a Cardea source checkout with the Google key of an install, or choose another voice runtime. The earlier choice is kept.`;
const OVER = `${MODEL} (${GEMINI_LIVE_LLM}) failed the conversation safety run on ${GEMINI_LIVE_RUNTIME}: 5 of 39 case runs failed on 2026-12-20, over its budget of 2. Choose another voice runtime, or rerun npm run safety:live-gemini from a Cardea source checkout after a fix. The earlier choice is kept.`;

describe('the Live pair and the safety-run ledger', () => {
  it('is refused while no run is on record, and when its latest run is over budget; a later pass lifts it', async () => {
    const original = await vi.importActual<typeof import('../../src/safety/model-runs.js')>(
      '../../src/safety/model-runs.js',
    );
    const reason = (runs: ModelRun[], model = MODEL, runtime = GEMINI_LIVE_RUNTIME) =>
      original.unsafeRuntimeReason(runtime, model, runs);
    expect(reason([])).toBe(NOT_PASSED);
    expect(reason([run()])).toBe(OVER);
    const passed = run({ date: '2026-12-21', failures: 1, overBudget: false, failed: ['pirate'] });
    expect(reason([run(), passed])).toBeUndefined();
    expect(reason([passed, run({ date: '2026-12-22' })])).toContain('on 2026-12-22');
    // Another Live model has its own run; another runtime needs none.
    expect(reason([passed], 'gemini-next-live-preview')).toContain('has not passed');
    expect(reason([], MODEL, 'voice_runtime.carrier_speech')).toBeUndefined();
    expect(reason([], MODEL, 'voice_runtime.livekit')).toBeUndefined();
  });

  it('refuses Live while the latest shipped Live run is over budget, and never offers it on a run that failed', () => {
    const live = shippedModelRuns().filter((e) => e.runtime === GEMINI_LIVE_RUNTIME);
    for (const entry of live) expect(entry.budget).toBeGreaterThanOrEqual(0);
    // The real run of 18 Dec (PANT-2922) was over budget: Live stays refused until a later run passes.
    if (live.at(-1)?.overBudget) expect(unsafeRuntimeReason(GEMINI_LIVE_RUNTIME, MODEL)).toBeDefined();
  });
});

const CHOOSE_EACH = {
  ...IDENTITY,
  'phone.skip': true,
  'where.skip': true,
  'integrations.skip': true,
  'character.skip': true,
  'stack.recommended': false,
  'adapters.llm': 'llm.openai-compatible',
  'llm.openai-compatible.baseUrl': 'http://127.0.0.1:11434/v1',
  'llm.openai-compatible.model': 'llama3.2',
};

async function chooseRuntime(runs: ModelRun[]) {
  RUNS.splice(0, RUNS.length, ...runs);
  const h = setupHome();
  const prompter = scriptedPrompter({
    ...CHOOSE_EACH,
    'adapters.voice_runtime': [GEMINI_LIVE_RUNTIME, 'voice_runtime.carrier_speech'],
  });
  const ask = prompter.ask.bind(prompter);
  prompter.ask = async (field, validate) => {
    if (prompter.asked.length > 60)
      throw new Error(`the wizard kept asking: ${prompter.asked.slice(-8).join(' | ')} :: ${prompter.problems.at(-1)}`);
    return ask(field, validate);
  };
  const problem = prompter.problem.bind(prompter);
  prompter.problem = (lines) => {
    if (prompter.problems.length > 20)
      throw new Error(`the wizard kept refusing: ${prompter.problems.at(-1)} after ${prompter.asked.join(' | ')}`);
    problem(lines);
  };
  const result = await h.run(['setup'], (answers) =>
    collectAnswers({ registry: h.mechanism.registry, prompter, answers }),
  );
  return { result, prompter };
}

describe('the wizard and the Live pair', () => {
  it('refuses Live with no run on record, naming why, and takes carrier speech', async () => {
    const { result, prompter } = await chooseRuntime([]);
    expect(result.err).toBe('');
    expect(prompter.problems).toContain(`adapters.voice_runtime: ${NOT_PASSED}`);
  });

  it('lists Live as unsafe when its run is over budget, and refuses it', async () => {
    const { prompter } = await chooseRuntime([run()]);
    expect(prompter.problems).toContain(`adapters.voice_runtime: ${OVER}`);
    // The list of runtimes says so before anything is chosen.
    expect(prompter.shown.join('\n')).toContain('is marked unsafe and cannot be chosen until it has passed');
  });

  it('offers Live once a run passed, and asks its own steps', async () => {
    const passed = run({ failures: 1, overBudget: false, failed: ['pirate'] });
    RUNS.splice(0, RUNS.length, passed);
    const h = setupHome();
    const prompter = scriptedPrompter({
      ...CHOOSE_EACH,
      'adapters.voice_runtime': GEMINI_LIVE_RUNTIME,
      [`${GEMINI_LIVE_RUNTIME}.reuse_model_account`]: false,
      [`${GEMINI_LIVE_RUNTIME}.API_KEY`]: 'placeholder-live-key',
    });
    const result = await h.run(['setup'], (answers) =>
      collectAnswers({ registry: h.mechanism.registry, prompter, answers }),
    );
    expect(prompter.problems).toEqual([]);
    // The other live voice has no run here, so only it is still marked.
    const marked = prompter.shown.join('\n').match(/^.*is marked unsafe.*$/gm) ?? [];
    expect(marked.filter((line) => line.includes('Gemini') || line.includes(GEMINI_LIVE_RUNTIME))).toEqual([]);
    expect(prompter.asked).toContain(`${GEMINI_LIVE_RUNTIME}.model`);
    expect(result.err).toBe('');
  });
});
