// PANT-2746: persona simulation findings 9-23 (docs/research/persona-sim.md), the screens and their
// copy. Each test names the finding it keeps fixed. Numbers are fictional (555-01xx).
import { describe, expect, it } from 'vitest';
import { FIELD_OPTION_LABELS } from '../../src/adapters/labels.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { homeCountry, internationalNumber, localeCountry, numberFormatHint } from '../../src/wizard/number-format.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { presetOf, SETUP_CHOICES } from '../../src/wizard/steps/core.js';
import {
  EXISTING_NUMBERS_KEY,
  existingNumbersFrom,
  existingNumbersStep,
  PHONE_NUMBER_STEP,
  phoneIntentFrom,
} from '../../src/wizard/steps/phone.js';
import { FORWARD_NUMBER_KEY, SCREENING_STEP, screeningBlock } from '../../src/wizard/steps/screening.js';
import { BOOT_STEP, PLACE_STEP } from '../../src/wizard/steps/where.js';

const registry = createAdapterMechanism({ env: {} }).registry;

const stepOf = (answers: Record<string, string | boolean>, id: string) =>
  buildWizardPlan(registry, presetOf(answers), answers).steps.find((step) => step.id === id);

const US = { 'numbers.twilio.country': 'US' };

/** Help text on one line, as a person reads it. */
const flat = (text: string | undefined) => (text ?? '').replace(/\s+/g, ' ');

/** The phone path with a carrier and its line chosen, so that the carrier's own screens are shown. */
const phonePath = (carrier: string) => ({
  'phone.skip': false,
  'reach.phone': true,
  'reach.carrier': carrier,
  'adapters.channel': `channel.phone-${carrier}`,
  'adapters.numbers': `numbers.${carrier}`,
});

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

  it('f20, f40, f12: where it runs says what each place means and what starting with the computer does', () => {
    expect(flat(PLACE_STEP.help)).toContain('Not sure? Keep this machine.');
    expect(BOOT_STEP.title).toBe('Start when the computer turns on');
    expect(flat(BOOT_STEP.help)).toContain('only while this computer is on and awake');
    expect(BOOT_STEP.help).not.toMatch(/systemd|launchd|Dockerfile/);
  });

  it('f25, f32: skipping where it runs says the receptionist has no model until one is chosen', () => {
    const help = SETUP_CHOICES.find((choice) => choice.id === 'where')?.help ?? '';
    expect(flat(help)).toContain('has no model, so it cannot talk with callers');
  });

  it('f42, f26, f13: the call screen fills in the default, says what "at once" counts and has no "Auth Token"', () => {
    const answers = phonePath('twilio');
    const calls = buildWizardPlan(registry, presetOf(answers), answers).steps.find((step) =>
      step.fields.some((field) => field.name.endsWith('maxConcurrentCalls')),
    );
    const max = calls?.fields.find((field) => field.name.endsWith('maxConcurrentCalls'));
    expect(max?.default).toBe('3');
    expect(max?.label).not.toContain('default');
    expect(flat(calls?.help)).toContain('does not ring you more often');
    for (const field of calls?.fields ?? []) expect(field.label).not.toContain('Auth Token');
  });

  it('f37, f45, f22: the Plivo screen says what Deepgram is and marks the shared-number questions, without "slug"', () => {
    const answers = phonePath('plivo');
    const steps = buildWizardPlan(registry, presetOf(answers), answers).steps;
    const calls = steps.find((step) => step.title === 'Plivo calls');
    expect(flat(calls?.help)).toContain('Deepgram, a speech service');
    for (const field of calls?.fields ?? []) {
      expect(field.label).not.toMatch(/slug|line owner|Auth Token/);
    }
    expect(FIELD_OPTION_LABELS['reach.carrier']?.plivo?.about).toContain('Deepgram, a speech service');
  });
});
