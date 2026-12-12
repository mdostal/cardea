// S1.78: connect reports trial accounts, and the label carries no credential.
import { describe, expect, it } from 'vitest';
import { SENTINEL_SID, SENTINEL_TOKEN } from '../../support/fake-twilio-http.js';
import { twilioOverFake } from './helpers.js';

describe('numbers.twilio connect', () => {
  it('trial accounts are reported', async () => {
    const full = await twilioOverFake({ accountType: 'Full' }).numbers.connect();
    const trial = await twilioOverFake({ accountType: 'Trial' }).numbers.connect();
    expect(full.trial).toBe(false);
    expect(trial.trial).toBe(true);
    for (const { accountLabel } of [full, trial]) {
      expect(accountLabel).toContain('Example workspace');
      expect(accountLabel).not.toContain(SENTINEL_SID);
      expect(accountLabel).not.toContain(SENTINEL_TOKEN);
    }
    expect(trial.accountLabel).toContain('trial');
  });
});
