// PANT-3162: the PANT-3147 walkthrough's recommended answers. Each is a suggestion a person is offered,
// so Enter in the terminal and Next in the browser take it; a script never does, and Enter through
// setup still gives a terminal-only receptionist that needs no key (B6.6).
import type { Answers } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createAdapterMechanism } from '../../src/core/main.js';
import { buildWizardPlan, NO_ADAPTER, type PlanStep } from '../../src/wizard/plan.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import { EXISTING_NUMBERS_STEP_ID, PHONE_NUMBER_KEY } from '../../src/wizard/steps/phone.js';
import { REACH_PHONE_KEY } from '../../src/wizard/steps/reach.js';
import { WHERE_BOOT_KEY } from '../../src/wizard/steps/where.js';
import { IDENTITY } from './support.js';

const registry = createAdapterMechanism({ env: {} }).registry;
const steps = (answers: Answers): PlanStep[] => buildWizardPlan(registry, presetOf(answers), answers).steps;
const stepOf = (answers: Answers, id: string) => steps(answers).find((step) => step.id === id);
const fieldOf = (answers: Answers, name: string) =>
  steps(answers)
    .flatMap((step) => step.fields)
    .find((field) => field.name === name);

/** A phone receptionist set up on the phone path, as the walkthrough's operator did. */
const PHONE = { ...IDENTITY, 'phone.skip': false, [REACH_PHONE_KEY]: true } satisfies Answers;

describe('PANT-3162 recommended answers', () => {
  it('#2: with "The AI model" set up and a hosted model, Gemini is suggested and the model is not called optional', () => {
    const hosted = { ...IDENTITY, 'model.skip': false, 'where.models': 'hosted' };
    const model = fieldOf(hosted, 'adapters.llm');
    expect(model?.suggested).toBe('llm.google');
    // A script still takes no model.
    expect(model?.default).toBe(NO_ADAPTER);
    expect(stepOf(hosted, 'adapters.llm')?.help).not.toContain('Optional');

    // Skipped, or with a local model, nothing is suggested.
    expect(fieldOf({ ...IDENTITY, 'model.skip': true }, 'adapters.llm')?.suggested).toBeUndefined();
    expect(fieldOf({ ...hosted, 'where.models': 'local' }, 'adapters.llm')?.suggested).not.toBe('llm.google');
    // Nor is a hosted provider marked: a person who chose their own computer picked it by its mark (PANT-3452).
    const marks = (answers: Answers) =>
      fieldOf(answers, 'adapters.llm')?.options?.filter((option) => option.label.endsWith('(recommended)')).length;
    expect(marks(hosted)).toBe(1);
    expect(marks({ ...hosted, 'where.models': 'local' })).toBe(0);
  });

  it('#3: "Phone provider" and "Where it runs" suggest skipping; after "set up now" the phone is suggested', () => {
    for (const id of ['choice.phone', 'choice.where']) {
      const skip = stepOf(IDENTITY, id)?.fields[0];
      expect(skip).toMatchObject({ suggested: true, default: false });
    }
    // The other choices keep their own starting answer.
    expect(stepOf(IDENTITY, 'choice.integrations')?.fields[0]?.suggested).toBeUndefined();

    const reach = (answers: Answers) => stepOf(answers, 'reach')?.fields.find((f) => f.name === REACH_PHONE_KEY);
    expect(reach({ ...IDENTITY, 'phone.skip': false })).toMatchObject({ suggested: true, default: false });
    expect(reach({ ...IDENTITY, 'phone.skip': true })?.suggested).toBeUndefined();
  });

  it('#2 and #3: with a phone set up, "Where it runs" is suggested set up, so Enter leaves a model to talk with', () => {
    const where = stepOf(PHONE, 'choice.where')?.fields[0];
    expect(where?.suggested).toBeUndefined();
    expect(where?.default).toBe(false);
    // "Answer a phone number?" left on no: the section is suggested skipped as before.
    expect(
      stepOf({ ...IDENTITY, 'phone.skip': false, [REACH_PHONE_KEY]: false }, 'choice.where')?.fields[0],
    ).toMatchObject({ suggested: true });
  });

  it('#9: buying a number asks for no number; the existing numbers step reads as optional, with an example', () => {
    const numbers = (choice: string) => ({
      ...PHONE,
      'adapters.numbers': 'numbers.twilio',
      'numbers.twilio.number_choice': choice,
    });
    expect(fieldOf(numbers('search_and_buy'), PHONE_NUMBER_KEY)).toMatchObject({ silent: true, default: '' });
    expect(fieldOf(numbers('use_existing'), PHONE_NUMBER_KEY)?.silent).toBeUndefined();

    const existing = stepOf(numbers('search_and_buy'), EXISTING_NUMBERS_STEP_ID);
    expect(existing?.title).toBe('Keep a number people already call?');
    expect(existing?.help).toContain('send the calls of an old mobile or your office line on to the assistant');
  });

  it('#19: with a phone number, starting at boot is suggested', () => {
    const boot = (answers: Answers) => fieldOf({ ...answers, 'where.skip': false }, WHERE_BOOT_KEY);
    expect(boot(PHONE)).toMatchObject({ suggested: true, default: false });
    expect(boot(IDENTITY)?.suggested).toBeUndefined();
    expect(boot({ ...PHONE, [REACH_PHONE_KEY]: false })?.suggested).toBeUndefined();
  });

  it('#12: an empty piece says why: handled by the phone company, or not needed', () => {
    const label = (answers: Answers, capability: string) =>
      stepOf(answers, 'choice.stack')?.stack?.find((row) => row.capability === capability)?.recommendedLabel;
    // On the phone, the carrier's speech hears and speaks, except that a Plivo line (the default
    // carrier, D71) is heard by its stt adapter, Deepgram unless another is chosen (PANT-2932).
    expect(label({ ...PHONE, 'reach.carrier': 'twilio' }, 'stt')).toBe('Handled by the phone company');
    expect(label(PHONE, 'stt')).toBe('Deepgram listening');
    expect(label(PHONE, 'tts')).toBe('Handled by the phone company');
    expect(label(PHONE, 'embeddings')).toBe('Not needed');
    // Without a phone, nothing listens or speaks for it.
    const typed = { ...IDENTITY, 'phone.skip': false, [REACH_PHONE_KEY]: false };
    for (const piece of ['voice_runtime', 'stt', 'tts', 'embeddings']) expect(label(typed, piece)).toBe('Not needed');
    for (const row of stepOf(PHONE, 'choice.stack')?.stack ?? []) expect(row.recommendedLabel).not.toBe('None');
  });

  it('#21: the booking time zone starts on the zone this machine is in', () => {
    const booking = { ...IDENTITY, 'integrations.skip': false, 'adapters.booking': 'booking.calcom' };
    expect(fieldOf(booking, 'booking.time_zone')?.suggested).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});
