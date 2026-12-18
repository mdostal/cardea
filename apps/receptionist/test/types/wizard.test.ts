// M5.68: wizard differs by type (`incoming-calls`, `full`, `internal-call-centre`).
import { describe, expect, it } from 'vitest';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { ACCOUNTS_KEYS_KEY, ACCOUNTS_MIN_ASSURANCE_KEY, ACCOUNTS_STEP_ID } from '../../src/wizard/steps/accounts.js';
import { ANSWERS_STEP_ID } from '../../src/wizard/steps/answers.js';
import { TYPE_PRESETS } from '../../src/wizard/steps/core.js';
import { IDENTITY, testRegistry } from '../wizard/support.js';

describe('M5.68 receptionist types wizard', () => {
  it('wizard differs by type', () => {
    const registry = testRegistry();
    const presetFor = (id: string) => {
      const found = TYPE_PRESETS.find((p) => p.id === id);
      if (!found) throw new Error(`missing preset ${id}`);
      return found;
    };

    const incoming = buildWizardPlan(registry, presetFor('incoming-calls'), IDENTITY);
    const incomingIds = incoming.steps.map((s) => s.id);
    expect(incomingIds).not.toContain(ANSWERS_STEP_ID);
    expect(incomingIds).not.toContain(ACCOUNTS_STEP_ID);

    const full = buildWizardPlan(registry, presetFor('full'), IDENTITY);
    const fullIds = full.steps.map((s) => s.id);
    expect(fullIds).toContain(ANSWERS_STEP_ID);
    expect(fullIds).not.toContain(ACCOUNTS_STEP_ID);

    const centre = buildWizardPlan(registry, presetFor('internal-call-centre'), IDENTITY);
    const centreIds = centre.steps.map((s) => s.id);
    expect(centreIds).toContain(ACCOUNTS_STEP_ID);

    // Memory choice offers external adapters first and explains account records live there.
    const memoryStep = centre.steps.find((s) => s.id === 'adapters.memory');
    expect(memoryStep).toBeDefined();
    expect(memoryStep?.help).toMatch(/account records/i);
    const memoryField = memoryStep?.fields[0];
    expect(memoryField?.choices).toEqual(['memory.other', 'memory.builtin']);

    // Accounts step collects keys and min_assurance with a plain-language explanation of each
    // assurance; since PANT-2740 they read by label, the ids staying the answers.
    const accountsStep = centre.steps.find((s) => s.id === ACCOUNTS_STEP_ID);
    expect(accountsStep).toBeDefined();
    expect(accountsStep?.help).not.toMatch(/carrier_attested/);
    expect(accountsStep?.help).toMatch(/calling number/i);
    expect(accountsStep?.help).toMatch(/verified/);
    expect(accountsStep?.fields[0]?.options?.map((option) => [option.value, option.label])).toEqual([
      ['carrier_attested', 'The phone company vouches for the number'],
      ['verified', 'The caller is verified'],
    ]);
    expect(accountsStep?.fields.map((f) => f.name)).toEqual([ACCOUNTS_MIN_ASSURANCE_KEY, ACCOUNTS_KEYS_KEY]);
  });
});
