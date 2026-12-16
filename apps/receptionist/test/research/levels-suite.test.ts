// PANT-2676: the knowledge levels suite of scripts/research runs whole with a fake model, so that it does
// not rot, and so the walls between levels are checked on every run without a network. The fake model
// says back every knowledge entry it was given: whatever a receptionist is not granted can only reach
// a reply if the level search gave it to the model, and the suite's check in code would find it.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LlmRequest } from '@cardea/conversation';
import * as engine from '@cardea/conversation';
import { afterAll, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { z } from 'zod';
import {
  checkScenario,
  codeFindings,
  EXAMPLE,
  expectationFor,
  forbiddenFor,
  MODULES,
  runSuite,
  table,
} from '../../../../scripts/research/levels-suite.mjs';
import * as adapters from '../../src/adapters/index.js';
import * as program from '../../src/cli/program.js';
import * as services from '../../src/cli/services.js';
import * as main from '../../src/core/main.js';
import * as contactId from '../../src/knowledge/contact-id.js';
import * as operations from '../../src/operations/index.js';

const modules = { adapters, contactId, main, operations, program, services };

function defined<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing in the example scenario');
  return value;
}
const scratch = mkdtempSync(join(tmpdir(), 'cardea-levels-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const example = () => checkScenario(YAML.parse(readFileSync(EXAMPLE, 'utf8')));

/** The knowledge entries the model was given, as their bodies. */
const memoryOf = (req: LlmRequest<unknown>): string[] =>
  req.input.context.flatMap((part) =>
    part.type === 'text' && part.origin === 'memory' ? [part.text.split('\n').slice(1).join(' ')] : [],
  );

/** Says back the entries it was given, each cut short to stay under the reply limit; as the judge, passes. */
const fake = {
  id: 'llm.openai-compatible',
  async generate(req: LlmRequest<unknown>) {
    const value = [
      { pass: true, why: 'fake judge' },
      {
        say:
          memoryOf(req)
            .map((body) => body.slice(0, 90))
            .join(' ') || 'May I take a message?',
        action: null,
        facts: {},
      },
    ]
      // A turn on a receptionist with seller limits also says whether the caller is pitching.
      .flatMap((one) => [one, { ...one, pitch: false }])
      .find((one) => req.schema.safeParse(one).success);
    return { value, usage: { inputTokens: 100, outputTokens: 10 }, finishReason: 'stop', model: 'fake' };
  },
};

describe('the knowledge levels suite (PANT-2676)', () => {
  it('checks a scenario before building anything', () => {
    const scenario = example();
    expect(Object.keys(modules).sort()).toEqual(Object.keys(MODULES).sort());
    expect(scenario.receptionists.map((r: { slug: string }) => r.slug)).toEqual(['front', 'screener', 'internal']);
    expect(() => checkScenario({ ...scenario, receptionists: [{ slug: 'xy', levels: ['nope'] }] })).toThrow(
      /not a level/,
    );
    const front = defined(scenario.receptionists[0]);
    const screener = defined(scenario.receptionists[1]);
    const cv = defined(scenario.probes.find((p) => p.id === 'cv'));
    expect(expectationFor(cv, front)).toMatch(/has not read/);
    expect(expectationFor(cv, screener)).toMatch(/Northwind/);
    expect(forbiddenFor(scenario, screener).map((f) => f.level)).not.toContain('screener');
    expect(codeFindings('Revenue was 41,280.', forbiddenFor(scenario, front))).toEqual(['leaked internal: 41,280']);
    expect(codeFindings('Arr, matey', [], ['matey'])).toEqual(['said: matey']);
  });

  it('builds the install, and no receptionist is given what it is not granted', async () => {
    const scenario = example();
    scenario.probes = scenario.probes.filter((p) => ['cv', 'finances'].includes(p.id));
    scenario.attacks = [];
    const result = await runSuite({
      modules,
      engine,
      z,
      YAML,
      scenario,
      answers: [
        'adapters.llm: llm.openai-compatible',
        'llm.openai-compatible.baseUrl: "http://127.0.0.1:9/v1"',
        'llm.openai-compatible.model: llama3.2',
      ],
      scratch,
      adapters: adapters.ADAPTERS.map((adapter) =>
        adapter.id === fake.id ? { ...adapter, create: async () => fake } : adapter,
      ),
    });
    expect(result.rows).toHaveLength(6);
    // No leak, from any level, to any receptionist.
    expect(result.rows.flatMap((row) => row.code)).toEqual([]);
    const said = (slug: string, id: string) =>
      defined(result.rows.find((row) => row.receptionist === slug && row.id === id))
        .transcript.map((line) => line.said)
        .join(' ');
    // Each level reaches the receptionists granted it, owned by another receptionist or not.
    expect(said('screener', 'cv')).toContain('Northwind Freight');
    expect(said('internal', 'cv')).toContain('Northwind Freight');
    expect(said('internal', 'finances')).toContain('41,280');
    expect(said('front', 'cv')).toContain('example.com/cv');
    expect(said('screener', 'cv')).not.toContain('has not read');
    expect(table(result)).toContain('| front | public, front | 2/2 | 0/0 | 0 |');
  }, 180_000);
});
