// PANT-2746: persona simulation findings 9-23 (docs/research/persona-sim.md), the screens and their
// copy. Each test names the finding it keeps fixed. Numbers are fictional (555-01xx).

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FIELD_OPTION_LABELS } from '../../src/adapters/labels.js';
import { MODEL_SUGGESTIONS } from '../../src/adapters/llm/models.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { homeCountry, internationalNumber, localeCountry, numberFormatHint } from '../../src/wizard/number-format.js';
import { buildWizardPlan, calendarForBooking } from '../../src/wizard/plan.js';
import { answersStep } from '../../src/wizard/steps/answers.js';
import { invitationsStep, inviteAddressStep, openingLineStep } from '../../src/wizard/steps/calendar.js';
import { IDENTITY_STEP, presetOf, SETUP_CHOICES } from '../../src/wizard/steps/core.js';
import {
  EXISTING_NUMBERS_KEY,
  existingNumbersFrom,
  existingNumbersStep,
  PHONE_NUMBER_STEP,
  PUBLIC_ADDRESS_STEP,
  phoneIntentFrom,
} from '../../src/wizard/steps/phone.js';
import { MEETING_RECORDING_REMINDER, ONLY_TEXT_LINE, RECORDING_REMINDER } from '../../src/wizard/steps/recording.js';
import { FORWARD_NUMBER_KEY, SCREENING_STEP, screeningBlock } from '../../src/wizard/steps/screening.js';
import { stackHeader } from '../../src/wizard/steps/stack.js';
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
    expect(internationalNumber('call 415 555 0123', 'US')).toBeUndefined();
    expect(internationalNumber('415 555 0123 ext 123', 'US')).toBeUndefined();
    expect(numberFormatHint('US')).toContain('+1 202 555 0123 in United States');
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
    expect(PHONE_NUMBER_STEP.help).toContain('Nothing is bought until you pick one');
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

  it('f25, f32: the model section says that without a model there is nobody to talk to', () => {
    const help = SETUP_CHOICES.find((choice) => choice.id === 'model')?.help ?? '';
    expect(flat(help)).toContain('Without one they cannot talk.');
  });

  it('f42, f26, f13: the call screen fills in the default, says what "at once" counts and has no "Auth Token"', () => {
    const answers = phonePath('twilio');
    const calls = buildWizardPlan(registry, presetOf(answers), answers).steps.find((step) =>
      step.fields.some((field) => field.name.endsWith('maxConcurrentCalls')),
    );
    const max = calls?.fields.find((field) => field.name.endsWith('maxConcurrentCalls'));
    expect(max?.default).toBe('3');
    expect(max?.label).not.toContain('default');
    expect(flat(calls?.help)).toContain('Even if you work alone, you can keep 3');
    expect(max?.label).toContain('the receptionist');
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

  it('f13 (stack): the stack screen says you need not understand it and what "Not sure" keeps', () => {
    const help = flat(stackHeader([]).help);
    expect(help).toContain('you do not need to understand them');
    expect(help).toContain('Not sure? Keep the recommended set');
    expect(help).not.toContain('Press Enter');
  });

  it('f17: the answers screen gives an example, a default and the commands without "slug"', () => {
    const help = flat(answersStep().help);
    expect(help).toContain('such as opening hours');
    expect(help).toContain('most people start with it off');
    expect(help).toContain('<short name>');
    expect(help).not.toContain('<slug>');
  });

  it('f18: the meeting screens say they are about meetings, whose address to use, and cite no regulation', () => {
    expect(flat(invitationsStep().help)).toContain('phone calls are not affected');
    expect(flat(inviteAddressStep().help)).toContain('not your own');
    expect(flat(inviteAddressStep().help)).toContain('does not create a mailbox');
    const opening = flat(openingLineStep().help);
    expect(opening).toContain('Not sure? Keep the standard line');
    expect(opening).not.toMatch(/Article|Regulation|AI Act/);
  });

  it('f19: the recording screen starts with what is recorded and keeps consent', () => {
    expect(RECORDING_REMINDER.split('\n')[0]).toContain('Whether the sound of phone calls is recorded');
    // PANT-3400: the install says plainly that only text is kept, and that audio is a choice.
    expect(RECORDING_REMINDER.split('\n')[1]).toBe(ONLY_TEXT_LINE);
    expect(MEETING_RECORDING_REMINDER.split('\n')[0]).toBe(ONLY_TEXT_LINE);
    expect(RECORDING_REMINDER).toMatch(/Consent:/);
  });

  it('f20 (example): the example answers file lists each provider’s suggestions in order', () => {
    const example = readFileSync(new URL('../../../../answers.example.yaml', import.meta.url), 'utf8');
    for (const [provider, { suggested }] of Object.entries(MODEL_SUGGESTIONS)) {
      expect(example.split('\n')).toContain(`#   llm.${provider}.model: ${suggested.join(', ')}`);
    }
    expect(example).toContain('adapters.memory: memory.builtin');
  });

  it('f21: the booking screen says what the chosen calendar can and cannot do', () => {
    const answers = { 'adapters.calendar': 'calendar.calcom' };
    expect(calendarForBooking(answers, ['booking.calcom', 'booking.none'])).toContain('To book on it too, choose');
    expect(calendarForBooking({ 'adapters.calendar': 'calendar.ics-feed' }, ['booking.calcom'])).toContain(
      'cannot book',
    );
    expect(calendarForBooking({}, ['booking.calcom'])).toBeUndefined();
  });

  it('f44: the one-line purpose is not asked; the roles say what each one is for', () => {
    expect(IDENTITY_STEP.fields.find((field) => field.name === 'blurb')?.silent).toBe(true);
  });

  it('f46: the public address screen says what to move to when calls must never be missed', () => {
    expect(flat(PUBLIC_ADDRESS_STEP.help)).toContain('move later to your own web address');
  });

  it('f14, f19: the carrier screen says what costs money before the number screens', () => {
    const answers = { 'phone.skip': false, 'reach.phone': true };
    expect(flat(stepOf(answers, 'carrier')?.help)).toContain('for each minute of calls');
  });
});

describe('PANT-3166 first setup', () => {
  it('preselects phone only after Set up now', () => {
    expect(stepOf({}, 'choice.phone')?.fields[0]?.suggested).toBe(true);
    expect(stepOf({}, 'reach')?.fields[0]?.suggested).toBeUndefined();
    expect(stepOf({ 'phone.skip': false }, 'reach')?.fields[0]?.suggested).toBe(true);
    expect(stepOf({ 'phone.skip': true }, 'reach')).toBeUndefined();
  });

  it('checks Plivo silently and only asks for routing on a shared line', () => {
    const answers = { ...phonePath('plivo'), 'adapters.stt': 'stt.deepgram' };
    const calls = stepOf(answers, 'channel.phone-plivo.calls');
    expect(calls?.fields[0]).toMatchObject({ silent: true, default: true });
    expect(calls?.fields.map((f) => f.name.split('.').at(-1))).toEqual(['same_account_as_number', 'shared']);
    expect(stepOf(answers, 'stt.deepgram.api_key')?.fields.map((f) => f.name)).toEqual([
      'stt.deepgram.DEEPGRAM_API_KEY',
    ]);
    const routing = 'channel.phone-plivo.routing';
    expect(stepOf(answers, routing)).toBeUndefined();
    expect(
      stepOf({ ...answers, 'channel.phone-plivo.shared': true }, routing)?.fields.map((f) => f.name.split('.').at(-1)),
    ).toEqual(['callers', 'menu', 'acceptFrom']);
    expect(stepOf(answers, 'numbers.plivo.number')?.fields.find((f) => f.name.endsWith('.area_code'))?.label).toBe(
      'Area code',
    );
  });

  it('uses carrier speech defaults on setup and exposes both controls in settings', () => {
    const answers = { ...phonePath('plivo'), 'adapters.voice_runtime': 'voice_runtime.carrier_speech' };
    const id = 'voice_runtime.carrier_speech.speech';
    const speech = stepOf(answers, id);
    expect(speech?.help).toContain('Plivo');
    expect(speech?.help).not.toContain('Twilio');
    expect(speech?.fields.map((f) => [f.silent, f.default])).toEqual([
      [true, 'welcome'],
      [true, true],
    ]);
    const settings = buildWizardPlan(registry, presetOf(answers), answers, 'voice_runtime');
    expect(settings.steps.find((s) => s.id === id)?.fields.map((f) => f.silent)).toEqual([undefined, undefined]);
  });

  it('defaults Google on setup and reserves background checks for custom setup', () => {
    const answers = { 'where.skip': false, 'adapters.llm': 'llm.google' };
    const custom = { ...answers, 'stack.recommended': false };
    expect(stepOf(answers, 'llm.google.model')?.fields[0]).toMatchObject({
      silent: true,
      default: MODEL_SUGGESTIONS.google.default,
    });
    expect(stepOf(custom, 'llm.google.model')?.fields[0]?.silent).toBeUndefined();
    expect(stepOf(answers, 'screening')?.fields.some((f) => f.name === 'brain.model')).toBe(false);
    expect(stepOf(custom, 'screening')?.fields.find((f) => f.name === 'brain.model')?.label).toBe(
      'Name of the second model (optional)',
    );
  });
});
