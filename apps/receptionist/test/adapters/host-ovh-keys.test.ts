// PANT-3358: renting at OVH with the three values its key page shows, and plain words when something is missing.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { OVH_KEY_PAGE, ovhDescriptor, ovhKeys, ovhSignature } from '../../src/adapters/host/ovh-us.js';
import { guideLines } from '../../src/wizard/guide.js';
import { fakeOvh, KEYS, SIGNED, service } from '../support/fake-ovh.js';

const token = (value: string) => Secret.of(value);

describe('OVH keys (PANT-3358)', () => {
  it('signs as OVH describes: the SHA-1 of the secret, the consumer key and the request joined by +', () => {
    // echo -n 'secret+consumer+GET+https://api.us.ovhcloud.com/1.0/me++1366560945' | sha1sum
    expect(ovhSignature('secret', 'consumer', 'GET', 'https://api.us.ovhcloud.com/1.0/me', '', 1366560945)).toBe(
      '$1$5a20e7e80842a7f9be05bfeb847ebb00cf9e76d1',
    );
  });

  it('rents with the three keys, on OVH’s own clock', async () => {
    const ovh = fakeOvh();
    const offer = await ovh.host.quote('US-EAST-VA');
    expect(await ovh.host.rent(offer, token(SIGNED))).toEqual({ order: 42, service });
    expect(ovh.spent()).toBe(true);
  });

  it('refused keys and an account with no payment method stop before a cart is made, and say what to redo', async () => {
    const wrong = fakeOvh();
    const offer = await wrong.host.quote('US-EAST-VA');
    await expect(wrong.host.rent(offer, token(ovhKeys(KEYS[0], 'mistyped', KEYS[2])))).rejects.toMatchObject({
      tell: expect.stringContaining('step 3'),
    });
    const broke = fakeOvh();
    broke.noPayment();
    await expect(broke.host.rent(offer, token(SIGNED))).rejects.toMatchObject({
      tell: expect.stringContaining('no payment method'),
    });
    for (const ovh of [wrong, broke]) expect(ovh.calls.some((call) => call.includes('/order/cart'))).toBe(false);
  });

  it('the walkthrough links the key page with only the rights renting needs', () => {
    expect(guideLines(ovhDescriptor).join('\n')).toContain(OVH_KEY_PAGE);
    const rights = OVH_KEY_PAGE.split('?')[1]?.split('&') ?? [];
    expect(rights).not.toContain('GET=/*');
    expect(rights.every((right) => /^(GET|POST)=\/(me|order\/cart|vps)(\/\*)?$/.test(right))).toBe(true);
  });
});
