// B6.2: no CLI flag accepts a secret, also once flags map to wizard answers. A protected value is typed
// at the masked prompt or named as a file; it is never a flag value and never an inline answer.
import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { createProgram } from '../../src/cli/program.js';
import { cliServices } from '../../src/cli/services.js';
import { operations } from '../../src/operations/index.js';
import { buildWizardPlan, type PlanField } from '../../src/wizard/plan.js';
import { runWizard } from '../../src/wizard/runner.js';
import { IDENTITY_STEP, TYPE_PRESETS, TYPE_STEP } from '../../src/wizard/steps/core.js';
import { RECORDING_STEP } from '../../src/wizard/steps/recording.js';
import { applySpy, IDENTITY, testRegistry } from './support.js';

const SECRET_NAME = /token|secret|key|pass|credential|auth|sid/i;
// A public key is made to be handed out; the operation behind the flag refuses anything else (D265).
const PUBLIC = new Set(['public-key']);

function commands(command: Command, path: string[] = []): { path: string; command: Command }[] {
  return [
    { path: path.join(' ') || command.name(), command },
    ...command.commands.flatMap((sub) => commands(sub, [...path, sub.name()])),
  ];
}

/** `--api-key`, `API_KEY` and `numbers.twilio.API_KEY` all read `apikey`. */
const squash = (name: string) => name.replace(/[^a-z0-9]/gi, '').toLowerCase();

function program(): Command {
  return createProgram({
    registry: operations,
    services: cliServices(),
    env: {},
    stdout: () => undefined,
    stderr: () => undefined,
    setExitCode: () => undefined,
  });
}

/** Every field the wizard can ask in this build: its own steps and every registered adapter's. */
function wizardFields(): PlanField[] {
  return [
    ...IDENTITY_STEP.fields,
    ...TYPE_STEP.fields,
    ...RECORDING_STEP.fields,
    ...ADAPTERS.flatMap((adapter) => adapter.wizardSteps.flatMap((step) => step.fields)),
  ];
}

describe('R0.16 wizard: no flag accepts a secret (B6.2)', () => {
  it('no command has a flag for a protected wizard field', () => {
    const secretFields = wizardFields().filter((field) => field.kind === 'secret');
    // The build really has protected fields to compare against.
    expect(secretFields.length).toBeGreaterThan(0);
    const names = new Set(secretFields.map((field) => squash(field.name)));

    const findings = commands(program()).flatMap(({ path, command }) =>
      command.options
        .filter((option) => option.required || option.optional) // boolean flags accept no value
        .filter((option) => !option.name().endsWith('-file') && !PUBLIC.has(option.name()))
        .filter((option) => names.has(squash(option.name())) || SECRET_NAME.test(option.name()))
        .map((option) => `${path}: ${option.flags}`),
    );
    expect(findings).toEqual([]);
  });

  it('every wizard field with a secret-shaped name is asked as a secret', () => {
    // A `text` field would be echoed at the prompt and accepted inline; a protected value must be `secret`.
    const echoed = wizardFields()
      .filter((field) => SECRET_NAME.test(field.name) && field.kind !== 'secret')
      .map((field) => field.name);
    expect(echoed).toEqual([]);
    // And an adapter's declared secret is never asked as anything else.
    for (const adapter of ADAPTERS) {
      const declared = new Set(adapter.secrets.map((secret) => secret.name));
      for (const field of adapter.wizardSteps.flatMap((step) => step.fields)) {
        if (declared.has(field.name)) expect(field.kind, `${adapter.id} ${field.name}`).toBe('secret');
      }
    }
  });

  it('answers mapped from flags cannot carry a protected value', async () => {
    const registry = testRegistry();
    const chosen = { ...IDENTITY, 'recording.audio_default': true, 'adapters.numbers': 'numbers.alpha' };
    const plan = buildWizardPlan(registry, TYPE_PRESETS[0] as (typeof TYPE_PRESETS)[number], chosen);
    const secret = plan.steps.flatMap((step) => step.fields).find((field) => field.kind === 'secret');
    expect(secret?.name).toBe('numbers.alpha.ACCOUNT_KEY');

    const spy = applySpy();
    const value = 'placeholder-flag-value-0002';
    const result = await runWizard({
      registry,
      scripted: true,
      answers: { ...chosen, 'numbers.alpha.plan': 'national', 'numbers.alpha.ACCOUNT_KEY': value },
      apply: spy.apply,
    });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toContain('It is never given inline.');
    expect(JSON.stringify(result)).not.toContain(value);
    expect(spy.calls).toEqual([]);
  });
});
