import { expect, it } from 'vitest';
import { collectAnswers } from '../../src/wizard/setup.js';
import { setupHome } from '../wizard/setup-support.js';
import { IDENTITY, scriptedPrompter } from '../wizard/support.js';

it('S11.05 creates a ready console-only receptionist and reviews every deferral', async () => {
  const h = setupHome();
  const prompter = scriptedPrompter({
    ...IDENTITY,
    'model.skip': true,
    'phone.skip': true,
    'where.skip': true,
    'integrations.skip': true,
    'character.skip': true,
  });
  const result = await h.run(['setup'], (answers) =>
    collectAnswers({ registry: h.mechanism.registry, prompter, answers }),
  );
  expect(result.err).toBe('');
  expect(result.code).toBe(0);
  // After the assistants and their roles (PANT-3395), each section opens with its own question.
  expect(prompter.asked.filter((name) => /^(?!type)\w+\.skip$/.test(name))).toEqual([
    'model.skip',
    'phone.skip',
    'where.skip',
    'integrations.skip',
    'character.skip',
  ]);
  // Each skipped choice, under its own heading, with the command that sets it up later.
  const shown = prompter.shown;
  for (const [title, capability] of [
    ['Phone', 'numbers'],
    ['The AI model', 'llm'],
    ['Where it runs', 'memory'],
    ['Calendar and other tools', 'calendar'],
    ['Character', 'character'],
  ]) {
    const skipped = `Skipped for now. To set it up later, in the terminal: cardea settings wizard studio ${capability}`;
    expect(shown).toContain(skipped);
    expect(shown[shown.lastIndexOf(skipped) - 1]).toBe(title);
  }
  expect(shown.filter((line) => line.startsWith('Skipped for now.'))).toHaveLength(5);
  expect(await h.rows()).toMatchObject([{ slug: 'studio', state: 'ready' }]);
  const adapters = (await h.settings('studio')).adapters as Record<string, unknown>;
  expect(Object.entries(adapters).filter(([, v]) => v !== null)).toEqual([
    ['memory', { id: 'memory.builtin', settings: {} }],
  ]);
});
