// S1.99: a contact's assurance comes from the channel and the carrier only. `carrier_attested` needs
// a request whose signature was checked and the carrier's passed full attestation; everything else is
// `claimed`. The number itself is never in the contact id.
import { digitsOf } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { phoneContact, VERIFIED_ATTESTATION } from '../../../src/adapters/channel/phone-twilio/handlers.js';
import { deriveContactId } from '../../../src/contracts/index.js';
import { eventually, OTHER_AUTH_TOKEN } from '../../support/fake-carrier.js';
import { FAKE_CALLER } from '../../support/fake-relay.js';
import { createStubHost } from '../../support/stub-host.js';
import { phoneRig, TEST_SALT } from './helpers.js';

const cases: Array<{
  name: string;
  stirVerstat: string | undefined;
  assurance: 'carrier_attested' | 'claimed';
  numberCheck: 'verified' | 'not_verified' | 'unchecked';
}> = [
  { name: 'verified', stirVerstat: VERIFIED_ATTESTATION, assurance: 'carrier_attested', numberCheck: 'verified' },
  {
    name: 'partial attestation',
    stirVerstat: 'TN-Validation-Passed-B',
    assurance: 'claimed',
    numberCheck: 'not_verified',
  },
  {
    name: 'gateway attestation',
    stirVerstat: 'TN-Validation-Passed-C',
    assurance: 'claimed',
    numberCheck: 'not_verified',
  },
  { name: 'failed', stirVerstat: 'TN-Validation-Failed-A', assurance: 'claimed', numberCheck: 'not_verified' },
  { name: 'not validated', stirVerstat: 'No-TN-Validation', assurance: 'claimed', numberCheck: 'not_verified' },
  {
    name: 'diverted',
    stirVerstat: 'TN-Validation-Passed-A-Diverted',
    assurance: 'claimed',
    numberCheck: 'not_verified',
  },
  // A value Cardea does not know is counted and could not be checked (PANT-3622).
  { name: 'wrong case', stirVerstat: 'tn-validation-passed-a', assurance: 'claimed', numberCheck: 'unchecked' },
  { name: 'absent', stirVerstat: undefined, assurance: 'claimed', numberCheck: 'unchecked' },
];

describe('phone channel assurance (S1.99)', () => {
  it('assurance comes from the channel and the carrier only', async () => {
    const host = createStubHost({ replies: ['Hello.'] });
    const { carrier } = phoneRig({ host, settings: { maxConcurrentCalls: 20 } });
    const expectedId = deriveContactId(TEST_SALT, 'phone', FAKE_CALLER);

    for (const [index, c] of cases.entries()) {
      const call = await carrier.call(c.stirVerstat === undefined ? {} : { stirVerstat: c.stirVerstat });
      // What the caller's own request claims about itself changes nothing.
      await call.connect();
      await eventually(() => host.sessions.length === index + 1);
      const contact = host.sessions[index]?.init.contact;
      expect(contact, c.name).toEqual({ contactId: expectedId, assurance: c.assurance });
      expect(host.sessions[index]?.init.numberCheck, c.name).toBe(c.numberCheck);
    }

    // A request with a verified attestation but another token's signature builds no contact at all.
    const forged = await carrier.call({ stirVerstat: VERIFIED_ATTESTATION, send: { token: OTHER_AUTH_TOKEN } });
    expect(forged.answer.status).toBe(403);
    expect(host.sessions).toHaveLength(cases.length);

    // The id is opaque: the same for the same number, and the number is not in it.
    expect(expectedId).toMatch(/^ct_[0-9a-f]{24}$/);
    expect(expectedId).not.toContain(digitsOf(FAKE_CALLER));
    // Only `ends` carries the number, for the stored record (D157); the events layer takes it off.
    expect(JSON.stringify(host.sessions.map(({ init: { ends: _ends, ...init } }) => init))).not.toContain(
      FAKE_CALLER.slice(1),
    );
  });

  it('phoneContact never attests without a checked signature or a readable number', () => {
    const base = { salt: TEST_SALT, callSid: 'call-fixture-0001', stirVerstat: VERIFIED_ATTESTATION };
    expect(phoneContact({ ...base, from: FAKE_CALLER, signatureValid: true }).assurance).toBe('carrier_attested');
    expect(phoneContact({ ...base, from: FAKE_CALLER, signatureValid: false }).assurance).toBe('claimed');
    expect(phoneContact({ ...base, from: 'anonymous', signatureValid: true }).assurance).toBe('claimed');
    expect(phoneContact({ ...base, from: undefined, signatureValid: true }).assurance).toBe('claimed');

    // Formatting does not change who it is; another salt (another receptionist) does.
    const spaced = phoneContact({ ...base, from: '+1 555 555 0101', signatureValid: true });
    expect(spaced.contactId).toBe(phoneContact({ ...base, from: FAKE_CALLER, signatureValid: true }).contactId);
    expect(phoneContact({ ...base, salt: 'another-salt', from: FAKE_CALLER, signatureValid: true }).contactId).not.toBe(
      spaced.contactId,
    );

    // Two withheld numbers are two contacts, never one shared "anonymous" caller.
    const first = phoneContact({ ...base, from: 'anonymous', signatureValid: true });
    const second = phoneContact({ ...base, callSid: 'call-fixture-0002', from: 'anonymous', signatureValid: true });
    expect(first.contactId).not.toBe(second.contactId);
  });
});
