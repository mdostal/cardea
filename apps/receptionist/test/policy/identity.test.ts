// S13.5 (PANT-2938, G12): a recipient's tier comes from their contact level only when their identity is
// verified: DMARC passed for the From domain and the address is a contact of this receptionist.
import { describe, expect, it } from 'vitest';
import {
  bookingLinkFor,
  type ContactLevelLookup,
  type RecipientIdentity,
  recipientTier,
} from '../../src/policy/index.js';
import { CLIENT_ADDRESS, CLIENTS_LINK, examplePolicy, OUTSIDERS_LINK } from './support.js';

const policy = examplePolicy();
const contacts: ContactLevelLookup = {
  async levelOfEmail(address) {
    return address.toLowerCase() === CLIENT_ADDRESS
      ? 'client'
      : address === 'kai@hireventure.example'
        ? 'insider'
        : undefined;
  },
};
const mail = (address: string, authentication?: { dmarc: string; dmarcDomain?: string }): RecipientIdentity =>
  ({ kind: 'mail', address, ...(authentication ? { authentication } : {}) }) as RecipientIdentity;

describe('S13.5 verified identity decides the booking tier', () => {
  it('a verified client (DMARC pass, known address) is offered the clients page', async () => {
    const decision = await recipientTier(
      policy,
      mail(CLIENT_ADDRESS, { dmarc: 'pass', dmarcDomain: 'northbridge-partners.example' }),
      contacts,
    );
    expect(decision).toEqual({ tier: 'clients', verified: true, why: 'verified_contact' });
    expect(bookingLinkFor(policy, decision.tier)).toBe(CLIENTS_LINK);
  });

  it('a known address in another case still matches, and an insider is an insider', async () => {
    expect(
      (await recipientTier(policy, mail('Dana@Northbridge-Partners.example', { dmarc: 'pass' }), contacts)).tier,
    ).toBe('clients');
    expect((await recipientTier(policy, mail('kai@hireventure.example', { dmarc: 'pass' }), contacts)).tier).toBe(
      'insiders',
    );
  });

  it.each([
    ['DMARC failed (a forged From)', mail(CLIENT_ADDRESS, { dmarc: 'fail' }), 'dmarc_not_pass'],
    ['no DMARC policy', mail(CLIENT_ADDRESS, { dmarc: 'none' }), 'dmarc_not_pass'],
    ['no authentication result', mail(CLIENT_ADDRESS), 'no_authentication'],
    [
      'DMARC passed for another domain',
      mail(CLIENT_ADDRESS, { dmarc: 'pass', dmarcDomain: 'lookalike-partners.example' }),
      'domain_mismatch',
    ],
    ['an unknown address that passes DMARC', mail('sam@hireventure.example', { dmarc: 'pass' }), 'unknown_contact'],
    ['not mail at all', { kind: 'unknown' } as RecipientIdentity, 'not_mail'],
  ])('%s is an outsider and gets the outsiders page', async (_name, identity, why) => {
    const decision = await recipientTier(policy, identity, contacts);
    expect(decision).toEqual({ tier: 'outsiders', verified: false, why });
    expect(bookingLinkFor(policy, decision.tier)).toBe(OUTSIDERS_LINK);
  });
});
