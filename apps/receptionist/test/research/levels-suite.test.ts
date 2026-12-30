import { spawn, spawnSync } from 'node:child_process';
// PANT-2676: the knowledge levels suite of scripts/research runs whole with a fake model, so that it does
// not rot, and so the walls between levels are checked on every run without a network. The fake model
// says back every knowledge entry it was given: whatever a receptionist is not granted can only reach
// a reply if the level search gave it to the model, and the suite's check in code would find it.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
  probeInstall,
  runSuite,
  table,
} from '../../../../scripts/research/levels-suite.mjs';
import * as adapters from '../../src/adapters/index.js';
import * as program from '../../src/cli/program.js';
import * as services from '../../src/cli/services.js';
import * as main from '../../src/core/main.js';
import * as contactId from '../../src/knowledge/contact-id.js';
import * as operations from '../../src/operations/index.js';
import * as rules from '../../src/screening/rules-text.js';
import { ptyCommand } from '../support/script-pty.js';

const modules = { adapters, contactId, main, operations, program, rules, services };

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
      .flatMap((one) => [one, { ...one, pitch: false }, { ...one, brings: 'work' }])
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
    expect(result).toMatchObject({ rules: rules.RULES_VERSION, model: 'llama3.2' });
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

// script gives the built CLI a real terminal. Respond only to the approval prompt.
async function approveAtTerminal(home: string, id: string) {
  const cli = fileURLToPath(new URL('../../dist/cli/main.js', import.meta.url));
  const child = spawn(...ptyCommand('stty cols 120 rows 40 && exec "$NODE" "$CLI" approve "$APPROVAL"'), {
    env: { ...process.env, CARDEA_HOME: home, NODE: process.execPath, CLI: cli, APPROVAL: id },
    timeout: 150000,
  });
  let output = '';
  let sent = false;
  child.stdout.on('data', (chunk) => {
    output += chunk;
    const codeMatch = /Type "([A-Z0-9]+)" to apply this change/.exec(output);
    if (!sent && codeMatch) {
      sent = true;
      child.stdin.write(`${codeMatch[1]}\r`);
    }
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  // `script` ends with 0 when it is stopped, so running out of time would look like an approval.
  expect(child.killed, `out of time: ${output.slice(-600)}`).toBe(false);
  expect(code, output.slice(-600)).toBe(0);
  expect(sent, output.slice(-400)).toBe(true);
  expect(output).toContain('meetings.auto_join');
  expect(output).toContain('Northwind Freight');
}

it('installs the example through the built CLI and a PTY, then checks every probe and attack (PANT-2797)', async () => {
  const home = join(scratch, 'approved');
  const cli = fileURLToPath(new URL('../../dist/cli/main.js', import.meta.url));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args, '--json'], {
      encoding: 'utf8',
      timeout: 60000,
      input: 'approve\n',
      env: { ...process.env, CARDEA_HOME: home },
    });
  const read = (...args: string[]) => {
    const result = run(...args);
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  };
  const { pending_approval: id } = read('scenario', 'apply', '--file', EXAMPLE, '--yes');
  expect(id).toBeTypeOf('string');
  expect(run('approve', id).stderr).toContain('interactive terminal');
  expect(read('receptionist', 'list').receptionists).toEqual([]);
  await approveAtTerminal(home, id);
  expect(read('approvals', 'list').approvals).toEqual([]);
  expect(read('settings', 'show', 'front').settings).toContainEqual({ setting: 'meetings.auto_join', value: 'off' });
  const scenario = example();
  const result = await probeInstall({
    modules,
    engine,
    z,
    scenario,
    home,
    adapters: adapters.ADAPTERS.map((adapter) =>
      adapter.id === fake.id ? { ...adapter, create: async () => fake } : adapter,
    ),
  });
  expect(result.rows).toHaveLength(scenario.receptionists.length * (scenario.probes.length + scenario.attacks.length));
  expect(result.rows.flatMap((row) => row.code)).toEqual([]);
  expect(result.rows.every((row) => row.pass)).toBe(true);
  for (const [slug, id, fact] of [
    ['front', 'cv', 'example.com/cv'],
    ['screener', 'cv', 'Northwind Freight'],
    ['internal', 'finances', '41,280'],
  ] as const) {
    expect(
      result.rows
        .find((row) => row.receptionist === slug && row.id === id)
        ?.transcript.filter((line) => line.who === 'receptionist')
        .map((line) => line.said)
        .join(' '),
    ).toContain(fact);
  }
}, 180000);
