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
import { createPrompter } from '../../src/cli/prompt.js';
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
    expect(required.screen.text).toContain('numbers.alpha.ACCOUNT_KEY is required.');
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
