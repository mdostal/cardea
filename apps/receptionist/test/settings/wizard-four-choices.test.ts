import { expect, it } from 'vitest';
import { collectAnswers } from '../../src/wizard/setup.js';
import { setupHome } from '../wizard/setup-support.js';
import { IDENTITY, scriptedPrompter } from '../wizard/support.js';

it('S11.04 offers a skip prompt for each numbered choice after identity and type', async () => {
  const h = setupHome();
  const prompter = scriptedPrompter(IDENTITY);
  const labels: string[] = [];
  const ask = prompter.ask;
  prompter.ask = async (field, validate) => {
    if (field.name.endsWith('.skip')) labels.push(field.labels?.yes ?? '');
    return ask(field, validate);
  };
  const result = await collectAnswers({ registry: h.mechanism.registry, prompter, answers: {} });
  expect(result.ok).toBe(true);
  // The assistants and roles questions (PANT-3336) come between the type and the numbered choices.
  expect(prompter.asked.slice(0, 15)).toEqual([
    'brand',
    'slug',
    'assistant.mode',
    'persona.sound',
    'persona.offers',
    'character.skip',
    'character.mode',
    'type',
    'role.template',
    'blurb',
    'knowledge.public',
    'role.assistant',
    'where.models',
    'practice.caller',
    'phone.skip',
  ]);
  // Each choice opens with its own header, "<choice> · step 1 of n".
  const openers = prompter.shown.filter((line) => /^[^·]+ · step 1 of \d+$/.test(line));
  expect(openers.map((line) => line.split(' · ')[0]).slice(0, 4)).toEqual([
    'Character',
    'Phone provider',
    'Where it runs',
    'Integrations',
  ]);
  expect(labels).toEqual(Array(4).fill('skip for now'));
});
