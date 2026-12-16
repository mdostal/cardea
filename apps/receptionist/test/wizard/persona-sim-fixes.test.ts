// PANT-2702 (S11.20): the top findings of the persona simulation (docs/research/persona-sim.md), fixed
// in copy, order and defaults. Each test names the finding it keeps fixed.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createAdapterMechanism } from '../../src/core/main.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { IDENTITY_STEP, presetOf } from '../../src/wizard/steps/core.js';

const registry = createAdapterMechanism({ env: {} }).registry;
const readme = readFileSync(new URL('../../../../README.md', import.meta.url), 'utf8');

/** The text of one `##` section of the README. */
function section(title: string): string {
  const [, rest = ''] = readme.split(`\n## ${title}\n`);
  return rest.split('\n## ')[0] ?? '';
}

const stepOf = (answers: Record<string, string | boolean>, id: string) =>
  buildWizardPlan(registry, presetOf(answers), answers).steps.find((step) => step.id === id);

describe('persona simulation fixes (S11.20)', () => {
  it('f01: the install section holds the install, not the Pantheon vision', () => {
    const install = section('Install in five minutes');
    for (const name of ['Pantheon', 'Rolodex', 'Mnemosyne', 'Consus', 'Janus', 'Portunus', 'Heimdall']) {
      expect(install, name).not.toContain(name);
    }
    expect(install).toContain('Open a terminal in the folder you cloned Cardea into');
    expect(section('The original vision')).toContain('Rolodex');
  });

  it('f03: the name callers hear comes first, then a short name for commands with an example', () => {
    expect(IDENTITY_STEP.fields.map((field) => [field.name, field.label])).toEqual([
      ['brand', 'Name callers hear'],
      ['slug', 'Short name for commands'],
      ['blurb', 'What it is for, in one line'],
    ]);
    expect(IDENTITY_STEP.help).toContain('for "Example Tax Desk", example-tax-desk');
    // The example in the help is itself a usable answer.
    expect(IDENTITY_STEP.check?.({ slug: 'example-tax-desk', brand: 'Example Tax Desk', blurb: '' })).toBeUndefined();
    expect(stepOf({}, 'identity')?.fields[0]?.name).toBe('brand');
  });
});
