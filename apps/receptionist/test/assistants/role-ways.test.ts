// PANT-3409. Every ready-made role brings its own way of working: what it is for, how it runs a conversation, what it asks and
// how it opens. Before this a sales role and a team role both followed the call screener's rules.
import { describe, expect, it } from 'vitest';
import { ROLE_TEMPLATES } from '../../src/assistants/model.js';
import { ROLE_WAYS } from '../../src/assistants/role-ways.js';
import { wearAssistant } from '../../src/assistants/wear.js';
import { DEFAULT_QUESTIONS, parseScreeningConfig, teamGreeting } from '../../src/screening/config.js';
import { personaBlock } from '../../src/settings/persona.js';
import { screeningBlock } from '../../src/wizard/steps/screening.js';

const block = (id: keyof typeof ROLE_WAYS) => {
  const { version: _, ...rest } = screeningBlock({}, 'Example Works', ROLE_WAYS[id]);
  return parseScreeningConfig(rest);
};

describe('the way each ready-made role works', () => {
  it('fits the settings it is stored in, for every role but the plain receptionist', () => {
    expect(Object.keys(ROLE_WAYS).sort()).toEqual(
      ROLE_TEMPLATES.map(({ id }) => id)
        .filter((id) => id !== 'external-receptionist')
        .sort(),
    );
    for (const way of Object.values(ROLE_WAYS)) {
      expect(personaBlock.safeParse({ purpose: way?.purpose, playbook: way?.playbook }).success).toBe(true);
    }
  });

  it('asks what each role needs to know, and leaves the receptionist its own questions', () => {
    expect(block('sales').questions.map(({ id }) => id)).toEqual(['reason', 'today', 'timing', 'name', 'company']);
    expect(block('internal-assistant').questions.map(({ id }) => id)).toEqual(['reason', 'name']);
    expect(block('external-receptionist').questions).toEqual(DEFAULT_QUESTIONS);
  });

  it('opens a team role with an offer of help, in the name of whoever wears it', () => {
    const setup = block('internal-assistant');
    expect(setup.greeting).toBe(teamGreeting('Example Works'));
    expect(wearAssistant(setup, { name: 'Emily', personality: {} }).greeting).toBe(
      'Hello, this is Emily, the automated assistant for Example Works. What can I do for you?',
    );
    expect(block('sales').greeting).toMatch(/Who am I speaking with\?$/);
  });
});
