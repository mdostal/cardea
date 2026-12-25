// PANT-3459: one question about the AI model, with its price. 1. "Where the model runs" is asked no more: the model
// question says first that Cardea runs on this computer either way, and lists the recommended model online, the
// other models online and one on your own computer, in that order. 2. Each model online says what it typically
// costs, as an amount. 3. "Talk to it first?" says the phone and the calendar come right after the test talk.
// 4. An answers file or script that still gives `where.models` works as before and is asked nothing more.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Answers } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { PRICES_AS_OF } from '../../src/adapters/prices.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { loadAnswersFile } from '../../src/wizard/answers.js';
import { COST_CALLS, modelCostNote } from '../../src/wizard/costs.js';
import { buildWizardPlan, type PlanStep } from '../../src/wizard/plan.js';
import { runWizard } from '../../src/wizard/runner.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import { MODEL_CHOICE_LEAD } from '../../src/wizard/steps/model-choice.js';
import { TALK_FIRST_STEP } from '../../src/wizard/steps/talk-first.js';
import { WHERE_MODELS_KEY } from '../../src/wizard/steps/where.js';
import { applySpy, forbiddenPrompter, IDENTITY, testRegistry } from './support.js';

const registry = createAdapterMechanism({ env: {} }).registry;
const steps = (answers: Answers): PlanStep[] => buildWizardPlan(registry, presetOf(answers), answers).steps;
const SET_UP = { ...IDENTITY, type: 'full', 'model.skip': false } satisfies Answers;
const modelField = (answers: Answers) =>
  steps(answers)
    .find((step) => step.id === 'adapters.llm')
    ?.fields.find((field) => field.name === 'adapters.llm');

describe('one question about the AI model (point 1)', () => {
  it('asks no "Where the model runs" after "set up now"', () => {
    const ids = steps(SET_UP).map((step) => step.id);
    expect(ids).not.toContain(WHERE_MODELS_KEY);
    expect(ids).toContain('adapters.llm');
  });

  it('opens with Cardea running on this computer either way', () => {
    const step = steps(SET_UP).find((one) => one.id === 'adapters.llm');
    expect(step?.help?.split('\n')[0]).toBe(MODEL_CHOICE_LEAD);
    expect(MODEL_CHOICE_LEAD).toBe(
      'Cardea itself runs on this computer either way; this is only about which AI it uses to think.',
    );
  });

  it('lists the recommended model first, the other models online, then one on your own computer', () => {
    const field = modelField(SET_UP);
    const pickable = (field?.options ?? []).filter((option) => option.planned === undefined);
    expect(pickable[0]).toMatchObject({ value: 'llm.google', label: 'Google Gemini (recommended)' });
    expect(field?.suggested).toBe('llm.google');
    const values = pickable.map((option) => option.value);
    const own = values.indexOf('llm.openai-compatible');
    expect(values.slice(1, own).sort()).toEqual(['llm.anthropic', 'llm.openai']);
    expect(pickable[own]?.label).toBe('A model on your own computer');
    expect(pickable[own]?.about).toMatch(/already run one, for example with Ollama/);
    // Only "no model" comes after it, which a script still takes when it names none.
    expect(values.slice(own + 1)).toEqual(['none']);
    expect(field?.choices).toEqual(values);
    expect(field?.default).toBe('none');
  });

  it('a model on your own computer starts at the local server address, as "own computer" did', () => {
    const own = { ...SET_UP, 'adapters.llm': 'llm.openai-compatible' };
    const field = steps(own)
      .flatMap((step) => step.fields)
      .find((one) => one.name === 'llm.openai-compatible.baseUrl');
    expect(field?.default).toBe('http://localhost:11434/v1');
  });
});

describe('what each model online costs (point 2)', () => {
  it('says the amount for 100 conversations at typical prices, with the date', () => {
    const options = modelField(SET_UP)?.options ?? [];
    for (const value of ['llm.google', 'llm.openai', 'llm.anthropic']) {
      const note = options.find((option) => option.value === value)?.note ?? '';
      expect(note, value).toMatch(/^Cost: about \$\d+\.\d\d for \d+ conversations, at typical prices as of /);
      expect(note, value).toContain(`for ${COST_CALLS} conversations, at typical prices as of ${PRICES_AS_OF}.`);
      expect(note.startsWith(modelCostNote(value, SET_UP) ?? '-'), value).toBe(true);
    }
  });

  it('shows no amount where the repository has none', () => {
    const options = modelField(SET_UP)?.options ?? [];
    for (const value of ['llm.openai-compatible', 'none'])
      expect(options.find((option) => option.value === value)?.note ?? '').not.toMatch(/about \$/);
  });
});

describe('"Talk to it first?" (point 3)', () => {
  it('says the phone and the calendar come right after the test talk, on the next page', () => {
    expect(TALK_FIRST_STEP.help).toContain(
      'Right after it, on the next page, you connect your phone and your calendar.',
    );
  });
});

describe('old answers with where.models (point 4)', () => {
  it('an answers file that gives where.models is read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'answers-'));
    const path = join(dir, 'answers.yaml');
    writeFileSync(
      path,
      [
        'slug: studio',
        'brand: Example Studio',
        'recording:',
        '  audio_default: true',
        'where.models: hosted',
        'adapters.llm: none',
      ].join('\n'),
    );
    expect(loadAnswersFile(path, registry).answers).toMatchObject({ 'where.models': 'hosted' });
  });

  it('a script that still gives where.models is asked nothing and keeps it', async () => {
    for (const models of ['hosted', 'local']) {
      const spy = applySpy();
      const prompter = forbiddenPrompter();
      const result = await runWizard({
        registry: testRegistry(),
        scripted: true,
        answers: { ...IDENTITY, 'recording.audio_default': true, 'model.skip': false, 'where.models': models },
        prompter,
        say: () => undefined,
        apply: spy.apply,
        verify: async () => ({ ok: true, lines: [] }),
      });
      expect(prompter.calls, models).toBe(0);
      expect(result, models).toMatchObject({ ok: true });
      expect(spy.calls[0]?.answers[WHERE_MODELS_KEY], models).toBe(models);
    }
  });

  it('the old question stays in the plan, as before, only when it is answered', () => {
    const ids = steps({ ...SET_UP, 'where.models': 'local' }).map((step) => step.id);
    expect(ids).toContain(WHERE_MODELS_KEY);
    // "Own computer" still ticks the model on your own computer, as it did.
    expect(modelField({ ...SET_UP, 'where.models': 'local' })?.default).toBe('llm.openai-compatible');
  });
});
