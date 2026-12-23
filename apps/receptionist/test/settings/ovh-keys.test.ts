// PANT-3358: OVH keys from OVH's own key page. The setup walkthrough links every step, requests carry OVH's
// documented signature with OVH's server time, an OAuth token still works, and a wrong, expired or
// under-permitted key or an account with no payment method says which step to redo before anything is ordered.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import {
  KEY_VALIDITY_SECONDS,
  keyPageLink,
  missingRights,
  OVH_KEY_PAGE,
  OVH_PAYMENT,
  OVH_SIGNUP,
  ovhSignature,
  ovhWalkthrough,
} from '../../src/adapters/host/ovh-keys.js';
import { ovhCredential } from '../../src/adapters/host/ovh-us.js';
import { KeyProblem } from '../../src/contracts/host.js';
import { hostRent } from '../../src/operations/ops/host.js';
import { prepareServer } from '../../src/where/bootstrap.js';
import { whereSteps } from '../../src/wizard/steps/where.js';
import { ALL_RIGHTS, fakeOvh, OVH_KEYS, ovhKeys, service } from '../support/fake-ovh.js';
import { ACCOUNT_KEY, alphaAnswers, request } from '../wizard/setup-support.js';
import { fakeServer, whereHome } from './where-harness.js';

describe('PANT-3358 OVH signature', () => {
  // The test vectors from OVH's own client library (ovh/python-ovh, tests/test_client.py).
  const AS = '9ufkBmLaTQ9nz5yMUlg79taH0GNnzDjk';
  const CK = '5mBuy6SUQcRw2ZUxg0cG68BoDKpED4KY';
  const URL = 'https://api.eu.ovhcloud.com/1.0/auth';
  const TIME = 1457018875;
  it('matches OVH’s documented example for GET, POST and DELETE', () => {
    expect(ovhSignature(AS, CK, 'GET', URL, '', TIME)).toBe('$1$52992e595b398f6aba591ee5925b379081614ced');
    expect(ovhSignature(AS, CK, 'POST', URL, '{"a":"b","c":"d"}', TIME)).toBe(
      '$1$ea0e0d82447373a3ddf5947065f1d519ca0bcaf2',
    );
    expect(ovhSignature(AS, CK, 'DELETE', URL, '', TIME)).toBe('$1$f685c165fa9da88b294b5fd2504588588105f994');
  });
  it('signs each request with OVH’s server time, not this machine’s clock', async () => {
    const ovh = fakeOvh();
    await ovh.host.check?.('inspect', ovhKeys());
    await ovh.host.inspect(service, ovhKeys());
    expect(ovh.calls.filter((c) => c === 'GET /auth/time')).toHaveLength(1);
    expect(ovh.signed()).toBe(2);
  });
});

describe('PANT-3358 key page link and walkthrough', () => {
  it('fills in the rights and a one-day validity, and nothing more', () => {
    const link = new URL(keyPageLink());
    expect(`${link.origin}${link.pathname}`).toBe(OVH_KEY_PAGE);
    expect(link.searchParams.get('duration')).toBe(String(KEY_VALIDITY_SECONDS));
    expect(KEY_VALIDITY_SECONDS).toBe(86400);
    const granted = ['GET', 'POST'].flatMap((method) =>
      link.searchParams.getAll(method).map((path) => ({ method, path })),
    );
    expect(granted).toEqual(expect.arrayContaining(ALL_RIGHTS));
    expect(granted).toHaveLength(ALL_RIGHTS.length);
    expect(link.searchParams.has('DELETE')).toBe(false);
    for (const need of ['rent', 'inspect', 'release'] as const) expect(missingRights(granted, need)).toEqual([]);
  });
  it('numbers the steps with a direct link for each', () => {
    const text = ovhWalkthrough();
    expect(text).toContain(`1. Create an OVH US account (skip if you have one): ${OVH_SIGNUP}`);
    expect(text).toContain(`2. Add a payment method to it: ${OVH_PAYMENT}`);
    expect(text).toContain(`3. Open OVH’s key page`);
    expect(text).toContain(keyPageLink());
    expect(text).toMatch(/4\. .*application key, application secret and consumer key at the hidden prompts/);
    expect(text).toContain('does not save them');
  });
  it('is the same text on the browser wizard page and at the terminal', () => {
    const rent = whereSteps({ 'where.place': 'rent-server', 'where.provider': 'host.ovh-us' }).find(
      (s) => s.id === 'where.provider',
    );
    expect(rent?.help).toContain(ovhWalkthrough());
    expect(hostRent.terminalHelp?.({ provider: 'host.ovh-us' } as never, {} as never)).toBe(ovhWalkthrough());
  });
});

describe('PANT-3358 keys are checked before anything is ordered', () => {
  const rejection = async (run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (error) {
      return error as Error;
    }
    throw new Error('expected a rejection');
  };
  it('a wrong key says to redo step 3', async () => {
    const ovh = fakeOvh();
    const keys = { ...ovhKeys(), applicationSecret: Secret.of('not-the-secret') };
    const error = await rejection(() => ovh.host.check?.('rent', keys) ?? Promise.resolve());
    expect(error).toBeInstanceOf(KeyProblem);
    expect(error.message).toMatch(/Redo step 3.*Nothing was ordered/);
    expect(error.message).not.toContain('not-the-secret');
    expect(ovh.ordered()).toBe(false);
  });
  it('an expired or unconfirmed key says to redo step 3', async () => {
    const ovh = fakeOvh();
    ovh.account.status = 'expired';
    const error = await rejection(() => ovh.host.check?.('rent', ovhKeys()) ?? Promise.resolve());
    expect(error.message).toMatch(/expired.*Redo step 3/);
  });
  it('an under-permitted key names the missing rights and step 3', async () => {
    const ovh = fakeOvh();
    ovh.account.rules = ALL_RIGHTS.filter((r) => !(r.method === 'POST' && r.path === '/order/cart/*'));
    const error = await rejection(() => ovh.host.check?.('rent', ovhKeys()) ?? Promise.resolve());
    expect(error.message).toContain('POST /order/cart/*/assign');
    expect(error.message).toContain('Redo step 3');
    // Inspecting needs none of the cart rights, so the same key still inspects.
    await expect(ovh.host.check?.('inspect', ovhKeys())).resolves.toBeUndefined();
    expect(ovh.ordered()).toBe(false);
  });
  it('an account with no valid payment method says to redo step 2', async () => {
    const ovh = fakeOvh();
    ovh.account.payment = [];
    const error = await rejection(() => ovh.host.check?.('rent', ovhKeys()) ?? Promise.resolve());
    expect(error.message).toMatch(/payment method.*Redo step 2/);
    expect(ovh.calls).toContain('GET /me/payment/method?status=VALID');
    expect(ovh.ordered()).toBe(false);
  });
  it('an OAuth access token still works, alone in the application key', async () => {
    const ovh = fakeOvh();
    const token = { applicationKey: Secret.of('sample-access'), applicationSecret: Secret.of('') };
    await expect(ovh.host.check?.('rent', token)).resolves.toBeUndefined();
    await expect(ovh.host.check?.('rent', Secret.of('sample-access'))).resolves.toBeUndefined();
    expect(await ovh.host.rent(await ovh.host.quote('US-EAST-VA'), token)).toMatchObject({ order: 42, service });
    expect(ovh.signed()).toBe(0);
  });
  it('two of three values asks for all three', () => {
    expect(() =>
      ovhCredential({ applicationKey: Secret.of(OVH_KEYS.applicationKey), consumerKey: Secret.of('x') }),
    ).toThrow(/all three values/);
  });
});

describe('PANT-3358 rental approval at the terminal', () => {
  it('shows the walkthrough, stops on no payment method before ordering, then rents on a retry', async () => {
    const remote = fakeServer();
    const ovh = fakeOvh();
    ovh.account.payment = [];
    const answers: Record<string, string> = {
      ovhApplicationKey: OVH_KEYS.applicationKey,
      ovhApplicationSecret: OVH_KEYS.applicationSecret,
      ovhConsumerKey: OVH_KEYS.consumerKey,
    };
    const h = whereHome({
      askSecret: async (field) => (answers[field.name] ? Secret.of(answers[field.name] ?? '') : undefined),
      deps: {
        host: ovh.host,
        prepareServer: (host) => prepareServer(host, () => true),
        ssh: (host) => {
          if (host !== `debian@${service}`) throw new Error('Wrong destination');
          return remote.host;
        },
      },
    });
    const made = await h.services.initInstance(
      h.home,
      request(
        {
          ...alphaAnswers('studio'),
          'where.skip': false,
          'where.place': 'rent-server',
          'where.provider': 'host.ovh-us',
          'where.region': 'US-WEST-OR',
        },
        { [ACCOUNT_KEY]: Secret.of('test-account-key-0000') },
      ),
    );
    const notes = made.ok ? (made.where ?? []).join('\n') : made.reason;
    const id = notes.match(/cardea approve (\S+)/)?.[1] ?? '';
    // Setup prints the walkthrough with this approval's id in step 4.
    expect(notes).toContain(ovhWalkthrough().replaceAll('<id>', id));

    const refused = await h.cli(['approve', id]);
    expect(refused.code).not.toBe(0);
    expect(refused.out).toContain(ovhWalkthrough());
    expect(`${refused.out}${refused.err}`).toMatch(/no valid payment method.*Redo step 2/);
    expect(ovh.ordered()).toBe(false);

    ovh.account.payment = [7];
    const approved = await h.cli(['approve', id, '--json']);
    expect(approved.err).toBe('');
    expect(approved.out).toContain('"order": 42');
    expect(approved.out).not.toMatch(/sample-(app-secret|consumer-key)/);
    expect(ovh.calls.filter((c) => c === 'POST /order/cart/cart/checkout')).toHaveLength(1);
  });
});
