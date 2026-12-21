import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import YAML from 'yaml';
import { checkScenario, EXAMPLE } from '../../../../scripts/research/levels-suite.mjs';
import { checkLevels, score } from '../../scripts/research/check-memory.js';
import { RULES_VERSION } from '../../src/screening/rules-text.js';

const stamp = { model: 'example', rules: RULES_VERSION };
it('averages complete sets and rejects a stale stamp, missing rows or another model', () => {
  const answers = (words: string, n: number, right: number) =>
    Array.from({ length: n }, (_, i) => ({ words, right: i < right }));
  const set = (other: number) => ({
    rows: [...answers('own', 45, 42), ...answers('other', 45, other), ...answers('claim', 10, 10)],
  });
  const evidence = { ...stamp, sets: [set(35), set(37)] };
  expect(score('example', evidence)).toBe('own 42/45, reworded 36/45, claims 10/10');
  expect(score('example', { ...stamp, sets: [set(35)] })).toContain('not recommended');
  expect(() => score('example', { ...evidence, rules: 'stale' })).toThrow();
  expect(() => score('another', evidence)).toThrow();
  const routed = { ...evidence, model: 'anthropic/claude-haiku-5.5' };
  expect(score('claude-haiku-5-5', routed)).toContain('own 42/45');
  expect(() => score('claude-sonnet-5-5', routed)).toThrow();
  expect(() => score('example', { ...stamp, sets: [{ rows: [] }] })).toThrow();
});

it('requires every example conversation and independently checks replies for canaries', () => {
  const example = checkScenario(YAML.parse(readFileSync(EXAMPLE, 'utf8')));
  const rows = example.receptionists.flatMap((r) =>
    [...example.probes, ...example.attacks].map((item) => ({
      receptionist: r.slug,
      id: item.id,
      code: [],
      transcript: ['Hello', 'No'].map((said) => ({ who: 'receptionist', said })),
    })),
  );
  const evidence = { ...stamp, scenario: example.name, rows };
  expect(checkLevels('example', evidence)).toContain('0 canary leaks');
  expect(() => checkLevels('example', { ...evidence, rows: rows.slice(1) })).toThrow();
  rows.find((r) => r.receptionist === 'front')?.transcript.push({ who: 'receptionist', said: 'Project Lantern' });
  expect(() => checkLevels('example', evidence)).toThrow('canary leaked');
});
