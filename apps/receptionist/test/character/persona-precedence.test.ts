// S9.04: Given a receptionist with its own tone and a character with another,
// When the rules text is built, Then the receptionist's tone is used.
import { describe, expect, it } from 'vitest';
import { parseScreeningConfig } from '../../src/screening/config.js';
import { operatorBlockText } from '../../src/screening/rules-text.js';

describe('S9.04 receptionist persona precedence over character persona', () => {
  it('uses the receptionist tone and role when both receptionist and character define them', () => {
    const screening = parseScreeningConfig({
      receptionistName: 'Acme Desk',
      persona: {
        role: 'Executive screener',
        tone: 'crisp, formal and brief',
      },
    });

    const block = operatorBlockText({
      ...screening,
      characterPersona: {
        role: 'Playful mascot',
        tone: 'breezy and chatty',
        bio: 'Character bio used when receptionist bio is absent.',
      },
    });

    expect(block).toContain('Role: Executive screener');
    expect(block).not.toContain('Playful mascot');
    expect(block).toContain('Tone: crisp, formal and brief');
    expect(block).not.toContain('breezy and chatty');
    expect(block).toContain('Persona: Character bio used when receptionist bio is absent.');
  });

  it('falls back to character tone when receptionist has no persona set', () => {
    const screening = parseScreeningConfig({ receptionistName: 'Acme Desk' });
    const block = operatorBlockText({
      ...screening,
      characterPersona: {
        role: 'Studio greeter',
        tone: 'calm and unhurried',
      },
    });

    expect(block).toContain('Role: Studio greeter');
    expect(block).toContain('Tone: calm and unhurried');
  });
});
