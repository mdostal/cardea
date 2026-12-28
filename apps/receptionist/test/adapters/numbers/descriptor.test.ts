// S1.84: the descriptor is complete, strict and its doctor is offline.
import { createDoctorContext, createRegistry } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { NUMBERS_TWILIO_ID, numbersTwilioDescriptor } from '../../../src/adapters/numbers/twilio/descriptor.js';
import { createFakeTwilioHttp } from '../../support/fake-twilio-http.js';

describe('numbers.twilio descriptor', () => {
  it('descriptor is complete and offline', async () => {
    const http = createFakeTwilioHttp();
    const descriptor = numbersTwilioDescriptor({ httpClient: http });
    const registry = createRegistry({ capabilities: ['numbers'], adapters: [descriptor] });
    expect(registry.get(NUMBERS_TWILIO_ID)).toBe(descriptor);

    expect(descriptor.settingsSchema.safeParse({}).success).toBe(true);
    expect(descriptor.settingsSchema.safeParse({ country: 'US', numberId: 'PN1', e164: '+14155550100' }).success).toBe(
      true,
    );
    expect(descriptor.settingsSchema.safeParse({ country: 'US', extra: 1 }).success).toBe(false);
    expect(descriptor.settingsSchema.safeParse({ e164: '4155550100' }).success).toBe(false);

    expect(descriptor.secrets.map((s) => [s.name, s.receptionistOnly, s.required])).toEqual([
      ['ACCOUNT_SID', true, true],
      ['AUTH_TOKEN', true, true],
    ]);

    const account = descriptor.wizardSteps.find((s) => s.id === 'account');
    expect(account?.fields.filter((f) => f.kind === 'secret').map((f) => f.name)).toEqual([
      'ACCOUNT_SID',
      'AUTH_TOKEN',
    ]);
    expect(account?.help).toMatch(/sign up/i);
    const number = descriptor.wizardSteps.find((s) => s.id === 'number');
    expect(number?.fields.find((f) => f.name === 'number_choice')?.choices).toEqual([
      'search_and_buy',
      'use_existing',
      'skip',
    ]);
    expect(number?.check?.({ number_choice: 'search_and_buy' })).toMatch(/country/);
    expect(number?.check?.({ number_choice: 'search_and_buy', country: 'US', area_code: '415' })).toBeUndefined();
    expect(number?.check?.({ number_choice: 'skip' })).toBeUndefined();

    const ctx = (set: string[]) =>
      createDoctorContext({
        scopeId: 'front-desk',
        displayName: 'Front desk',
        dir: '/nonexistent',
        hasSecret: async (name) => set.includes(name),
        env: () => undefined,
      });
    const missing = await descriptor.doctor(ctx(['ACCOUNT_SID']));
    expect(missing).toEqual([
      expect.objectContaining({
        level: 'fail',
        message: expect.stringContaining('AUTH_TOKEN'),
        fix: expect.stringContaining('wizard'),
      }),
    ]);
    expect((await descriptor.doctor(ctx(['ACCOUNT_SID', 'AUTH_TOKEN'])))[0]?.level).toBe('ok');
    expect(http.requests).toHaveLength(0);
  });
});
