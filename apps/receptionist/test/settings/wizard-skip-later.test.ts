import { expect, it } from 'vitest';
import { createAdapterMechanism } from '../../src/core/main.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import { plainAnswers, request, setupHome } from '../wizard/setup-support.js';
import { scriptedPrompter } from '../wizard/support.js';

it('S11.06 settings wizard after skipping yields the same stored settings as choosing the model up front', async () => {
  const h = setupHome();
  const model = {
    'adapters.llm': 'llm.openai-compatible',
    'llm.openai-compatible.baseUrl': 'http://127.0.0.1:11434/v1',
    'llm.openai-compatible.model': 'llama3.2',
  };
  expect(await h.services.initInstance(h.home, request({ ...plainAnswers('early'), ...model }))).toMatchObject({
    ok: true,
  });
  expect(
    await h.services.createReceptionist(h.home, request({ ...plainAnswers('later'), 'where.skip': true })),
  ).toMatchObject({ ok: true });
  expect(await h.settings('later')).toMatchObject({ adapters: { llm: null } });
  const prompter = scriptedPrompter(model);
  const change = await h.run(['settings', 'wizard', 'later', 'llm'], (answers, scope) =>
    collectAnswers({ registry: h.mechanism.registry, prompter, answers, ...(scope ? { scope } : {}) }),
  );
  expect(change.err).toBe('');
  expect(change.code).toBe(0);
  expect(await h.settings('later')).toEqual(await h.settings('early'));
});

it('asks for a carrier in settings even when the default setup would silently choose none', async () => {
  const registry = createAdapterMechanism({ env: {} }).registry;
  const plan = buildWizardPlan(registry, presetOf({}), {}, 'numbers');
  const field = plan.next?.fields[0];
  expect(field?.choices).toContain('numbers.plivo');
  expect(field?.silent).not.toBe(true);
});
