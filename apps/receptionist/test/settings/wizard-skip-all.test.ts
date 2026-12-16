import { expect, it } from 'vitest';
import { collectAnswers } from '../../src/wizard/setup.js';
import { setupHome } from '../wizard/setup-support.js';
import { IDENTITY, scriptedPrompter } from '../wizard/support.js';

it('S11.05 creates a ready console-only receptionist and reviews every deferral', async () => {
  const h = setupHome();
  const prompter = scriptedPrompter({
    ...IDENTITY,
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
  expect(prompter.asked.slice(4, 8)).toEqual(['phone.skip', 'where.skip', 'integrations.skip', 'character.skip']);
  expect(prompter.shown.filter((line) => line.startsWith('Skipped '))).toEqual([
    'Skipped Phone provider — cardea settings wizard studio numbers',
    'Skipped Where it runs — cardea settings wizard studio llm',
    'Skipped Integrations — cardea settings wizard studio calendar',
    'Skipped Character — cardea settings wizard studio character',
  ]);
  expect(await h.rows()).toMatchObject([{ slug: 'studio', state: 'ready' }]);
  const adapters = (await h.settings('studio')).adapters as Record<string, unknown>;
  expect(Object.entries(adapters).filter(([, v]) => v !== null)).toEqual([
    ['memory', { id: 'memory.builtin', settings: {} }],
  ]);
});
