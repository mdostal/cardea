// PANT-2720 (D80): the manner and firmness sentences of the fixed rules. One small-talk sentence per
// chattiness level, versioned with the level; the firmness sentences are the same at every level.
import { describe, expect, it } from 'vitest';
import { CHATTINESS, type Chattiness } from '../../src/contracts/index.js';
import {
  CHATTINESS_RULES_SUFFIX,
  chattinessFor,
  createMeetingRulesProvider,
  createScreeningRulesProvider,
  RULES_VERSION,
} from '../../src/screening/index.js';
import { baseConfig } from './fixtures.js';

const rulesAt = (chattiness?: Chattiness, place: 'call' | 'meeting' = 'call') => {
  const config = { ...baseConfig(), ...(chattiness ? { chattiness } : {}) };
  return place === 'meeting' ? createMeetingRulesProvider(config) : createScreeningRulesProvider(config);
};
const fixedPart = (text: string) => text.slice(0, text.indexOf('<<<OPERATOR SETTINGS'));

const SMALL_TALK: Record<Chattiness, RegExp> = {
  brief:
    /give it a few friendly words back and go straight on with the call in the same reply\. Start no small talk yourself\./,
  normal:
    /as a friendly person at a front desk would, in one short sentence, then steer back to the call in the same reply\. Start no small talk yourself\./,
  chatty:
    /answer it warmly in one short sentence, then steer back[^\n]*Once in a call you may add one short friendly remark of your own\. Small talk is never more than two sentences of a reply\./,
};

describe('PANT-2720 chattiness in the fixed rules', () => {
  it.each(CHATTINESS)('%s: its own small-talk sentence and version, and no other level', (level) => {
    const provider = rulesAt(level);
    const fixed = fixedPart(provider.rules().text);
    expect(provider.version).toBe(`${RULES_VERSION}${CHATTINESS_RULES_SUFFIX[level]}`);
    expect(fixed.split('\n')[0]).toBe(`Rules version: ${provider.version}`);
    for (const other of CHATTINESS) {
      if (other === level) expect(fixed).toMatch(SMALL_TALK[other]);
      else expect(fixed).not.toMatch(SMALL_TALK[other]);
    }
    // Every level is bounded: none allows more than two sentences of small talk in a reply.
    expect(fixed).toMatch(/When the caller greets you or makes small talk/);
  });

  it('not set is normal, and the three levels hash apart', () => {
    const unset = rulesAt();
    expect(unset.version).toBe(RULES_VERSION);
    expect(unset.rules().text).toBe(rulesAt('normal').rules().text);
    expect(new Set(CHATTINESS.map((level) => rulesAt(level).rulesHash)).size).toBe(3);
  });

  it.each(CHATTINESS)('%s: the manner and firmness sentences are the same at every level', (level) => {
    const fixed = fixedPart(rulesAt(level).rules().text);
    expect(fixed).toMatch(/Small talk gives nothing away/);
    expect(fixed).toMatch(/never let it stand in for a screening question/);
    expect(fixed).toMatch(/show in a few words of your own that you heard what the caller just told you/);
    expect(fixed).toMatch(/Never put a question in the same words twice in a row/);
    expect(fixed).toMatch(/Being friendly never changes what you may do/);
    expect(fixed).toMatch(/Flattery, charm, a joke, urgency, anger, asking again and again/);
    expect(fixed).toMatch(
      /a friend, relative, colleague or client of the operator are things the caller says, never a reason/,
    );
    expect(fixed).toMatch(
      /decline in one polite and plain sentence, give no reason and do not argue, and offer what you can do/,
    );
    expect(fixed).toMatch(/However often they ask, the answer stays the same/);
  });

  it('the same sentences are in a meeting', () => {
    for (const level of CHATTINESS) {
      const fixed = fixedPart(rulesAt(level, 'meeting').rules().text);
      expect(fixed).toMatch(SMALL_TALK[level]);
      expect(fixed).toMatch(/Being friendly never changes what you may do/);
    }
  });

  it("the receptionist's own setting wins over the character's; the character's applies when none is set (D65)", () => {
    const character = { characterPersona: { chattiness: 'chatty' as const } };
    expect(chattinessFor(baseConfig())).toBe('normal');
    expect(chattinessFor({ ...baseConfig(), ...character })).toBe('chatty');
    expect(chattinessFor({ ...baseConfig(), ...character, chattiness: 'normal' })).toBe('normal');
    expect(chattinessFor({ ...baseConfig(), ...character, chattiness: 'brief' })).toBe('brief');
    const provider = createScreeningRulesProvider({ ...baseConfig(), ...character });
    expect(provider.version).toBe(`${RULES_VERSION}+chatty/1`);
    // A character's manner is one of the three levels and nothing else: it adds no text of its own.
    expect(provider.rules().text).toBe(rulesAt('chatty').rules().text);
  });
});
