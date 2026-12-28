// PANT-3358: renting at OVH with the three values its key page shows, and plain words when something is missing.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { missingRights, OVH_KEY_PAGE, ovhDescriptor, ovhKeys, ovhSignature } from '../../src/adapters/host/ovh-us.js';
import { KeyProblem } from '../../src/contracts/host.js';
import { guideLines } from '../../src/wizard/guide.js';
import { fakeOvh, KEY_PAGE_RIGHTS, KEYS, SIGNED, service } from '../support/fake-ovh.js';

const token = (value: string) => Secret.of(value);

describe('OVH keys (PANT-3358)', () => {
  it('signs as OVH describes: the SHA-1 of the secret, the consumer key and the request joined by +', () => {
    // echo -n 'secret+consumer+GET+https://api.us.ovhcloud.com/1.0/me++1366560945' | sha1sum
    expect(ovhSignature('secret', 'consumer', 'GET', 'https://api.us.ovhcloud.com/1.0/me', '', 1366560945)).toBe(
      '$1$5a20e7e80842a7f9be05bfeb847ebb00cf9e76d1',
    );
  });

  it('matches the test vectors in OVH’s own client library (ovh/python-ovh, tests/test_client.py)', () => {
    const secret = '9ufkBmLaTQ9nz5yMUlg79taH0GNnzDjk';
    const consumer = '5mBuy6SUQcRw2ZUxg0cG68BoDKpED4KY';
    const url = 'https://api.eu.ovhcloud.com/1.0/auth';
    const body = '{"a":"b","c":"d"}';
    const time = 1457018875;
    expect(ovhSignature(secret, consumer, 'GET', url, '', time)).toBe('$1$52992e595b398f6aba591ee5925b379081614ced');
    expect(ovhSignature(secret, consumer, 'POST', url, body, time)).toBe('$1$ea0e0d82447373a3ddf5947065f1d519ca0bcaf2');
    expect(ovhSignature(secret, consumer, 'PUT', url, body, time)).toBe('$1$0fdc3ed192ffbf3d1be414dbb733bbb7729500ee');
    expect(ovhSignature(secret, consumer, 'DELETE', url, '', time)).toBe('$1$f685c165fa9da88b294b5fd2504588588105f994');
    const call = 'https://api.eu.ovhcloud.com/1.0/call';
    expect(ovhSignature(secret, consumer, 'GET', call, '', time)).toBe('$1$4f3e3e887cc2ce88a0078801d849b8e2c482e997');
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
    expect(
      rights.every(
        (right) => right === 'GET=/auth/currentCredential' || /^(GET|POST)=\/(me|order\/cart|vps)(\/\*)?$/.test(right),
      ),
    ).toBe(true);
    // The link's rights cover every call renting, inspecting and releasing makes.
    for (const need of ['rent', 'inspect', 'release'] as const)
      expect(missingRights(KEY_PAGE_RIGHTS, need)).toEqual([]);
  });
});

describe('OVH keys are checked before anything is ordered (PANT-3392)', () => {
  const problem = async (run: () => Promise<unknown> | undefined) => {
    try {
      await run();
    } catch (error) {
      return error as KeyProblem;
    }
    throw new Error('expected a rejection');
  };

  it('asks OVH what the key may do, and names each missing right and step 3', async () => {
    const ovh = fakeOvh();
    ovh.credential.rules = KEY_PAGE_RIGHTS.filter((rule) => !(rule.method === 'POST' && rule.path === '/order/cart/*'));
    const error = await problem(() => ovh.host.check?.('rent', token(SIGNED)));
    expect(error).toBeInstanceOf(KeyProblem);
    expect(error.tell).toContain('POST /order/cart/*/assign, POST /order/cart/*/vps');
    expect(error.tell).toContain('step 3');
    expect(error.tell).toContain(OVH_KEY_PAGE);
    expect(ovh.calls).toContain('GET /auth/currentCredential');
    // Inspecting needs none of the cart rights, so the same key still inspects.
    await expect(ovh.host.check?.('inspect', token(SIGNED))).resolves.toBeUndefined();
    expect(ovh.ordered()).toBe(false);
  });

  it('a key made without the right to read itself is told which right is missing', async () => {
    const ovh = fakeOvh();
    ovh.refuse('NOT_GRANTED_CALL');
    const error = await problem(() => ovh.host.check?.('inspect', token(SIGNED)));
    expect(error.tell).toContain('lack rights Cardea needs: GET /auth/currentCredential');
  });

  it('tells a wrong key from an expired one', async () => {
    const wrong = fakeOvh();
    const mistyped = await problem(() => wrong.host.check?.('rent', token(ovhKeys(KEYS[0], 'mistyped', KEYS[2]))));
    expect(mistyped.tell).toMatch(/^OVH did not accept the keys\. Make new ones \(step 3\)/);
    expect(mistyped.tell).not.toContain('mistyped');

    const refused = fakeOvh();
    refused.refuse('INVALID_CREDENTIAL');
    const expired = await problem(() => refused.host.check?.('rent', token(SIGNED)));
    expect(expired.tell).toMatch(/^These OVH keys have expired or were never confirmed.*step 3/);

    const pending = fakeOvh();
    pending.credential.status = 'pendingValidation';
    expect((await problem(() => pending.host.check?.('release', token(SIGNED)))).tell).toContain('expired');
    for (const ovh of [wrong, refused, pending]) expect(ovh.ordered()).toBe(false);
  });

  it('an account with no payment method says to redo step 2, and only renting needs one', async () => {
    const ovh = fakeOvh();
    ovh.noPayment();
    expect((await problem(() => ovh.host.check?.('rent', token(SIGNED)))).tell).toContain('(step 2)');
    await expect(ovh.host.check?.('inspect', token(SIGNED))).resolves.toBeUndefined();
    expect(ovh.ordered()).toBe(false);
  });

  it('an OAuth access token cannot be read for rights, so one call shows OVH takes it', async () => {
    const ovh = fakeOvh();
    await expect(ovh.host.check?.('rent', token('sample-access'))).resolves.toBeUndefined();
    expect(ovh.calls).toContain('GET /me');
    expect(ovh.calls).not.toContain('GET /auth/currentCredential');
  });
});
