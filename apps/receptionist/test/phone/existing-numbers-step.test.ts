// s11-one-phone: the wizard's "Keep your current number? (optional)" step (titled "Your existing
// numbers" until PANT-3162, walkthrough #9). It follows the number step on the phone
// path, checks what it is given, and the old lines it names are carried into the phone intent.
import { describe, expect, it } from 'vitest';
import {
  EXISTING_NUMBERS_KEY,
  EXISTING_NUMBERS_STEP,
  existingNumbersFrom,
  PHONE_NUMBER_KEY,
  phoneIntentFrom,
} from '../../src/wizard/steps/phone.js';

// Fictional numbers only.
const OLD = '+12025550142';
const OTHER = '+442079460999';

describe('the existing numbers wizard step', () => {
  it('is titled as a question about keeping the current number, with an example, and is optional', () => {
    expect(EXISTING_NUMBERS_STEP.title).toBe('Keep a number people already call?');
    expect(EXISTING_NUMBERS_STEP.help?.split('\n')[0]).toBe(
      'You can send the calls of an old mobile or your office line on to the assistant.',
    );
    expect(EXISTING_NUMBERS_STEP.fields.map((f) => [f.name, f.required])).toEqual([[EXISTING_NUMBERS_KEY, false]]);
    expect(EXISTING_NUMBERS_STEP.check?.({})).toBeUndefined();
  });

  it('reads numbers separated by commas, drops repeats and refuses anything else', () => {
    expect(existingNumbersFrom(`${OLD}, ${OTHER}; ${OLD}`)).toEqual({ ok: true, numbers: [OLD, OTHER] });
    expect(existingNumbersFrom('')).toEqual({ ok: true, numbers: [] });
    expect(existingNumbersFrom(`${OLD}, call me maybe`)).toEqual({ ok: false, bad: 'call me maybe' });
    expect(EXISTING_NUMBERS_STEP.check?.({ [EXISTING_NUMBERS_KEY]: 'not a number' })).toMatch(/is not a phone number/);
  });

  it("refuses the receptionist's own number as an old line", () => {
    expect(EXISTING_NUMBERS_STEP.check?.({ [PHONE_NUMBER_KEY]: OLD, [EXISTING_NUMBERS_KEY]: OLD })).toMatch(
      /own number/,
    );
  });

  it('carries the old lines into the phone intent', () => {
    const out = phoneIntentFrom({ [EXISTING_NUMBERS_KEY]: `${OLD},${OTHER}` }, { number_choice: 'skip' });
    expect(out).toMatchObject({ ok: true, intent: { existing: [OLD, OTHER] } });
    const none = phoneIntentFrom({}, { number_choice: 'skip' });
    expect(none.ok && none.intent.existing).toBeUndefined();
  });
});
