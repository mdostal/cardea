// The prompt wrapper (D33): the one file that imports the prompt library, with the terminal streams
// passed in, and a masked prompt for protected values.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  collectModuleReferences,
  engineDependencyFindings,
  listSourceFiles,
  parseFile,
  readJson,
} from '../../../../test/support/source-scan.js';
import { createLinePrompter, createPrompter } from '../../src/cli/prompt.js';
import type { PlanField } from '../../src/wizard/plan.js';
import { WizardCancelled } from '../../src/wizard/runner.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const WRAPPER = ['cli', 'prompt.ts'].join(sep);

const isPromptLibrary = (specifier: string) => specifier === '@clack/prompts' || specifier.startsWith('@clack/');

function promptImporters(srcDir: string): string[] {
  const files = new Set<string>();
  for (const file of listSourceFiles(srcDir)) {
    for (const ref of collectModuleReferences(parseFile(file))) {
      if (isPromptLibrary(ref.specifier)) files.add(relative(srcDir, file));
    }
  }
  return [...files].sort();
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** A prompter on in-memory streams, the text it wrote, and a way to type. */
function terminal() {
  const input = new PassThrough();
  const output = new PassThrough();
  const screen = { text: '' };
  output.on('data', (chunk: Buffer) => {
    screen.text += chunk.toString('utf8');
  });
  const type = async (keys: readonly string[]) => {
    for (const key of keys) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      input.write(key);
    }
  };
  return { prompter: createPrompter({ input, output }), screen, type };
}

const SECRET_FIELD: PlanField = {
  name: 'numbers.alpha.ACCOUNT_KEY',
  label: 'Account key',
  kind: 'secret',
  required: true,
};

describe('R0.16 wizard prompt wrapper', () => {
  it('prompt.ts is the only file importing @clack/prompts', () => {
    expect(promptImporters(appSrc)).toEqual([WRAPPER]);

    // The scan sees a planted second importer, in any import form.
    for (const planted of [
      "import { text } from '@clack/prompts';\nexport { text };\n",
      "export { password } from '@clack/prompts';\n",
      "import * as core from '@clack/core';\nexport { core };\n",
    ]) {
      const dir = mkdtempSync(join(tmpdir(), 'cardea-prompt-'));
      scratch.push(dir);
      mkdirSync(join(dir, 'wizard'));
      writeFileSync(join(dir, 'wizard', 'planted.ts'), planted);
      expect(promptImporters(dir)).toEqual([join('wizard', 'planted.ts')]);
    }

    // It is a dependency of the application only; the engine still lists nothing but its zod peer.
    const app = readJson(join(repoRoot, 'apps', 'receptionist', 'package.json')) as {
      dependencies: Record<string, string>;
    };
    expect(app.dependencies['@clack/prompts']).toMatch(/^\d+\.\d+\.\d+$/);
    const engine = readJson(join(repoRoot, 'packages', 'conversation', 'package.json'));
    expect(JSON.stringify(engine)).not.toContain('@clack');
    expect(engineDependencyFindings(engine, readJson(join(repoRoot, 'package-lock.json')))).toEqual([]);
  });

  it('a secret field is read with the masked prompt: nothing typed reaches the output', async () => {
    const { prompter, screen, type } = terminal();
    const typed = 'placeholder-typed-value-0003';
    const pending = prompter.askSecret(SECRET_FIELD);
    await type([...typed, '\r']);
    const secret = await pending;

    expect(secret?.reveal()).toBe(typed);
    expect(String(secret)).toBe('[redacted]');
    // The injected stream received the prompt, and no part of the value: not whole, not any run of it.
    expect(screen.text).toContain('Account key');
    expect(screen.text).not.toContain(typed);
    for (let i = 0; i + 4 <= typed.length; i += 1) {
      expect(screen.text).not.toContain(typed.slice(i, i + 4));
    }
    // One mask character per key, so the operator sees progress and nothing else.
    expect(screen.text).toContain('▪'.repeat(typed.length));
  });

  it('an optional secret left empty is no value, and a required one is asked again', async () => {
    const optional = terminal();
    const left = optional.prompter.askSecret({ ...SECRET_FIELD, required: false });
    await optional.type(['\r']);
    expect(await left).toBeUndefined();

    const required = terminal();
    const pending = required.prompter.askSecret(SECRET_FIELD);
    await required.type(['\r', 'a', 'b', '\r']);
    expect((await pending)?.reveal()).toBe('ab');
    // The question is named by its label, never by its key (PANT-2741).
    expect(required.screen.text).toContain('Account key is required.');
    expect(required.screen.text).not.toContain('numbers.alpha.ACCOUNT_KEY');
  });

  it('a carrier key may be left empty at the masked prompt, which says how (PANT-2743)', async () => {
    const { prompter, screen, type } = terminal();
    const left = prompter.askSecret({ ...SECRET_FIELD, later: 'numbers' });
    await type(['\r']);
    expect(await left).toBeUndefined();
    expect(screen.text).toContain('(Enter: give it later)');
    expect(screen.text).not.toContain('is required.');
  });

  it('text, choice and confirm take Enter for the preselected answer and report validation', async () => {
    const text = terminal();
    const slug = text.prompter.ask({ name: 'slug', label: 'Slug', kind: 'text', required: true }, (value) =>
      value === '' ? 'slug is required (Slug).' : undefined,
    );
    await text.type(['\r', 's', '1', '\r']);
    expect(await slug).toBe('s1');
    expect(text.screen.text).toContain('slug is required (Slug).');

    const choice = terminal();
    const picked = choice.prompter.ask(
      {
        name: 'type',
        label: 'Type',
        kind: 'choice',
        required: true,
        choices: ['incoming-calls', 'full'],
        default: 'full',
      },
      () => undefined,
    );
    await choice.type(['\r']);
    expect(await picked).toBe('full');

    const confirm = terminal();
    const yes = confirm.prompter.confirm('Create this receptionist?');
    await confirm.type(['\r']);
    expect(await yes).toBe(true);
  });

  it('what the wizard shows is inert, and leaving the prompt cancels', async () => {
    const shown = terminal();
    shown.prompter.step('Review', 'What will be created.');
    shown.prompter.say(['brand: Example\u001b[2J Studio']);
    shown.prompter.problem(['identity: slug: not usable']);
    expect(shown.screen.text).toContain('What will be created.');
    expect(shown.screen.text).toContain('brand: Example\\u{001b}[2J Studio');
    expect(shown.screen.text).not.toContain('\u001b[2J');
    expect(shown.screen.text).toContain('identity: slug: not usable');

    const left = terminal();
    const pending = left.prompter.ask({ name: 'slug', label: 'Slug', kind: 'text', required: true }, () => undefined);
    const outcome = pending.catch((error: unknown) => error);
    await left.type(['\u0003']);
    expect(await outcome).toBeInstanceOf(WizardCancelled);
  });
});

/** The line prompter on in-memory streams: the piped lines in, and what it wrote. */
function piped(lines: readonly string[]) {
  const input = new PassThrough();
  const output = new PassThrough();
  const screen = { text: '' };
  output.on('data', (chunk: Buffer) => {
    screen.text += chunk.toString('utf8');
  });
  input.end(lines.map((line) => `${line}\n`).join(''));
  return { prompter: createLinePrompter({ input, output }), screen };
}

describe('R0.16 wizard prompt wrapper: input that is not a terminal', () => {
  it('each question takes the next line, and an empty line takes the preselected answer', async () => {
    const { prompter, screen } = piped(['studio', '', 'nope', 'full', '', 'no', '', 'Bad', 'ok']);
    const text = (name: string, initial?: string): PlanField => ({
      name,
      label: name,
      kind: 'text',
      required: true,
      ...(initial === undefined ? {} : { default: initial }),
    });
    const type: PlanField = {
      name: 'type',
      label: 'Type',
      kind: 'choice',
      required: true,
      choices: ['incoming-calls', 'full'],
      default: 'incoming-calls',
    };
    const record: PlanField = {
      name: 'recording.audio_default',
      label: 'Record call audio?',
      kind: 'boolean',
      required: true,
      suggested: true,
      labels: { yes: 'record', no: 'do not record' },
    };
    const lower = (value: string | boolean) => (value === 'Bad' ? 'not usable' : undefined);

    expect(await prompter.ask(text('slug'), () => undefined)).toBe('studio');
    expect(await prompter.ask(type, () => undefined)).toBe('incoming-calls');
    // A line that is not a choice is reported and the question is asked again.
    expect(await prompter.ask(type, () => undefined)).toBe('full');
    expect(await prompter.ask(record, () => undefined)).toBe(true);
    expect(await prompter.ask(record, () => undefined)).toBe(false);
    expect(await prompter.confirm('Create this receptionist?')).toBe(true);
    expect(await prompter.ask(text('brand'), lower)).toBe('ok');
    expect(screen.text).toContain('Choose one of the numbers 1 to 2.');
    // A question is named by its label only, never with its key beside it (PANT-2741).
    expect(screen.text).toContain('Record call audio? [record]: ');
    expect(screen.text).not.toContain('recording.audio_default');
    expect(screen.text).not.toContain('(slug)');
    expect(screen.text).toContain('not usable');

    // The input has ended: the next question cancels instead of waiting or assuming an answer.
    await expect(prompter.ask(record, () => undefined)).rejects.toBeInstanceOf(WizardCancelled);
    await expect(prompter.confirm('Create this receptionist?')).rejects.toBeInstanceOf(WizardCancelled);
  });

  it('a protected value is never read from piped input', async () => {
    const typed = 'placeholder-piped-value-0005';
    const { prompter, screen } = piped([typed, 'next-answer']);
    // An optional one is left empty and takes no line; a required one stops the run.
    expect(await prompter.askSecret({ ...SECRET_FIELD, required: false })).toBeUndefined();
    await expect(prompter.askSecret(SECRET_FIELD)).rejects.toBeInstanceOf(WizardCancelled);
    expect(screen.text).toContain('this input is not a terminal');
    expect(screen.text).not.toContain(typed);
    // The lines are still there for the questions that do take one, and are not echoed.
    expect(await prompter.ask({ name: 'slug', label: 'Slug', kind: 'text', required: true }, () => undefined)).toBe(
      typed,
    );
    expect(screen.text).not.toContain(typed);
  });

  it('a carrier key is left empty from piped input, for the wizard to ask whether it is given later (PANT-2743)', async () => {
    const typed = 'placeholder-piped-value-0006';
    const { prompter, screen } = piped([typed]);
    expect(await prompter.askSecret({ ...SECRET_FIELD, later: 'numbers' })).toBeUndefined();
    expect(screen.text).toContain('Account key is left empty.');
    expect(screen.text).not.toContain(typed);
    // No line was taken for it.
    expect(await prompter.ask({ name: 'slug', label: 'Slug', kind: 'text', required: true }, () => undefined)).toBe(
      typed,
    );
  });

  it('what it shows is inert', async () => {
    const { prompter, screen } = piped([]);
    prompter.step('Review', 'What will be created.');
    prompter.say(['brand: Example\u001b[2J Studio']);
    prompter.problem(['identity: slug: not usable']);
    expect(screen.text).toContain('What will be created.');
    expect(screen.text).toContain('brand: Example\\u{001b}[2J Studio');
    expect(screen.text).not.toContain('\u001b[2J');
    expect(screen.text).toContain('identity: slug: not usable');
  });
});

it('typing a calendar ID replaces primary, while Enter accepts it', async () => {
  for (const replacement of ['team', '']) {
    const { prompter, type } = terminal();
    const answer = prompter.ask(
      { name: 'calendar', label: 'Calendar', kind: 'text', required: true, default: 'primary' },
      // As the wizard checks a required field: an empty value is refused.
      (value) => (value === '' ? 'needs a value' : undefined),
    );
    await type([...replacement, '\r']);
    expect(await answer).toBe(replacement || 'primary');
  }
});

describe('PANT-3395 tick boxes at the terminal', () => {
  const ROLES: PlanField = {
    name: 'roles',
    label: 'Roles',
    kind: 'multi',
    required: true,
    choices: ['front', 'sales', 'team'],
    options: [
      { value: 'front', label: 'Front desk', about: 'Answers everyone.' },
      { value: 'sales', label: 'Sales', about: 'Listens to a pitch.' },
      { value: 'team', label: 'Team assistant', about: 'Works for your own people.' },
    ],
    default: 'front',
  };
  const needsOne = (value: string | boolean) => (value === '' ? 'Tick at least one.' : undefined);

  it('space ticks, Enter answers with the ticked ids, and each box says what it is', async () => {
    const { prompter, screen, type } = terminal();
    const answer = prompter.ask(ROLES, needsOne);
    // Down to the second box, tick it, answer.
    await type(['\u001b[B', ' ', '\r']);
    expect(await answer).toBe('front,sales');
    expect(screen.text).toContain('Front desk - Answers everyone.');
  });

  it('piped input takes numbers, Enter keeps the ticks and 0 is none', async () => {
    const { prompter, screen } = piped(['', '1, 3', '9', '2', '0', '1', '0']);
    expect(await prompter.ask(ROLES, needsOne)).toBe('front');
    expect(await prompter.ask(ROLES, needsOne)).toBe('front,team');
    // A number that is no box is named, and the question asked again.
    expect(await prompter.ask(ROLES, needsOne)).toBe('sales');
    expect(screen.text).toContain('Type numbers from 1 to 3.');
    // None is refused where one is needed, and taken where it is not.
    expect(await prompter.ask(ROLES, needsOne)).toBe('front');
    expect(screen.text).toContain('Tick at least one.');
    expect(await prompter.ask({ ...ROLES, required: false }, () => undefined)).toBe('');
    expect(screen.text).toContain('1. [x] Front desk: Answers everyone.');
  });
});
