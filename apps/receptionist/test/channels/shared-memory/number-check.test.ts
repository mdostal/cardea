// PANT-3622: a known contact's number that the phone network did not verify unlocks nothing. The
// assurance is the one the Plivo channel gives the callback's STIR/SHAKEN answer; only `Verified`
// brings back what the receptionist remembers of the caller.
import { describe, expect, it } from 'vitest';
import { plivoNumberCheck } from '../../../src/adapters/channel/number-check.js';
import { phoneContact } from '../../../src/adapters/channel/phone-twilio/handlers.js';
import { memoryTexts, PHONE, sharedMemoryRig } from './rig.js';

const assuranceOf = (stir: string | undefined) =>
  phoneContact({
    salt: 'any',
    from: PHONE,
    stirVerstat: undefined,
    numberCheck: plivoNumberCheck(stir),
    signatureValid: true,
    callSid: 'call-fixture-3622',
  }).assurance;

describe('a known number the network did not verify (PANT-3622)', () => {
  it('gets no remembered facts unless the number is verified', async () => {
    const r = await sharedMemoryRig();
    const known = await r.call({ assurance: assuranceOf('Verified') });
    await known.say('My order number for the walnut desk is 4711.');
    await known.hangUp();

    for (const stir of ['Not Verified', 'Not Applicable', undefined, 'Partially Verified']) {
      const assurance = assuranceOf(stir);
      expect(assurance, String(stir)).toBe('claimed');
      const call = await r.call({ assurance });
      const before = r.model.requests.length;
      await call.say('What was the order number of my walnut desk again?');
      expect(memoryTexts(r.model.requests[before]), String(stir)).toEqual([]);
      await call.hangUp();
    }

    const verified = await r.call({ assurance: assuranceOf('Verified') });
    const before = r.model.requests.length;
    await verified.say('What was the order number of my walnut desk again?');
    expect(memoryTexts(r.model.requests[before]).join()).toContain('4711');
    await verified.hangUp();
    expect(r.errors).toEqual([]);
  });
});
