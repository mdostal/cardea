// PANT-2746: persona simulation findings 9-23 (docs/research/persona-sim.md), the screens and their
// copy. Each test names the finding it keeps fixed. Numbers are fictional (555-01xx).
import { describe, expect, it } from 'vitest';
import { createAdapterMechanism } from '../../src/core/main.js';
import { homeCountry, internationalNumber, localeCountry, numberFormatHint } from '../../src/wizard/number-format.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import {
  EXISTING_NUMBERS_KEY,
  existingNumbersFrom,
  existingNumbersStep,
  PHONE_NUMBER_STEP,
  phoneIntentFrom,
} from '../../src/wizard/steps/phone.js';
import { FORWARD_NUMBER_KEY, SCREENING_STEP, screeningBlock } from '../../src/wizard/steps/screening.js';

const registry = createAdapterMechanism({ env: {} }).registry;

const stepOf = (answers: Record<string, string | boolean>, id: string) =>
  buildWizardPlan(registry, presetOf(answers), answers).steps.find((step) => step.id === id);

const US = { 'numbers.twilio.country': 'US' };

describe('persona simulation fixes: screens and copy (PANT-2746)', () => {
  it('the home country is the carrier search country, otherwise the locale region', () => {
    expect(homeCountry({ 'numbers.twilio.country': 'gb' }, 'en-US')).toBe('GB');
    expect(homeCountry({}, 'en-US')).toBe('US');
    expect(homeCountry({}, 'de')).toBe('DE');
    expect(localeCountry(undefined)).toBeUndefined();
    expect(localeCountry('not a locale')).toBeUndefined();
  });

  it('f16, existing-number refusals: a number written as at home is taken and stored in international form', () => {
    expect(internationalNumber('(415) 555-0123', 'US')).toBe('+14155550123');
    expect(internationalNumber('+1 415 555 0123')).toBe('+14155550123');
    expect(internationalNumber('415 555 0123')).toBeUndefined();
    expect(numberFormatHint('US')).toContain('in United States');
    expect(numberFormatHint('US')).toContain('works too');
    expect(numberFormatHint(undefined)).not.toContain('works too');
  });

  it('f24, f43: the existing-numbers screen has no commands, "port" or "VoIP", and takes a number typed as at home', () => {
    const step = existingNumbersStep('US');
    for (const word of ['cardea ', '--', 'port', 'VoIP', 'retire', 'international form']) {
      expect(step.help, word).not.toContain(word);
    }
    expect(step.help).toContain('in United States');
    expect(step.check?.({ ...US, [EXISTING_NUMBERS_KEY]: '(415) 555-0123, 415-555-0124' })).toBeUndefined();
    expect(step.check?.({ ...US, [EXISTING_NUMBERS_KEY]: 'call me maybe' })).toMatch(
      /"call me maybe" is not a phone number/,
    );
    expect(existingNumbersFrom('(415) 555-0123', 'US')).toEqual({ ok: true, numbers: ['+14155550123'] });
    const intent = phoneIntentFrom(
      { ...US, [EXISTING_NUMBERS_KEY]: '(415) 555-0123' },
      { number_choice: 'skip', country: 'US' },
    );
    expect(intent.ok && intent.intent.existing).toEqual(['+14155550123']);
  });

  it('f19, f14: the number screen is short, names no script field and says nothing is bought here', () => {
    expect(PHONE_NUMBER_STEP.help).not.toMatch(/phone\.buy|first_match|script|international form/);
    expect(PHONE_NUMBER_STEP.help).toContain('nothing is bought until you pick one');
    expect(PHONE_NUMBER_STEP.help?.split('\n').length).toBeLessThanOrEqual(3);
  });

  it('f16: the forward screen shows an example in the home country and stores a national number in international form', () => {
    expect(stepOf({ 'numbers.twilio.country': 'GB' }, 'forward_target')?.help).toContain('in United Kingdom');
    expect(stepOf({}, 'forward_target')?.help).not.toContain('international form');
    const block = screeningBlock({ ...US, [FORWARD_NUMBER_KEY]: '(415) 555-0123' }, 'Example');
    expect(block.forwardTargets).toEqual([expect.objectContaining({ e164: '+14155550123' })]);
  });

  it('f18, f36: screening says "leave empty", not "press Enter", and an empty list is a choice, not a warning', () => {
    expect(SCREENING_STEP.help).not.toContain('Enter');
    expect(SCREENING_STEP.help).not.toContain('nobody is put through');
    expect(SCREENING_STEP.help).toContain('urgent');
    expect(SCREENING_STEP.fields.map((field) => field.label)).not.toContain('Greeting (Enter for the standard one)');
  });
});
