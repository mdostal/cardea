// B6.17: a receptionist whose adapter requires a protected value that is missing is never reported
// ready. The adapter check itself reports it, whatever the adapter's own doctor says.
import type { AdapterDescriptor } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { type AdapterDoctorTarget, adapterFindings } from '../../src/core/doctor.js';
import { memoryBackend } from '../support/adapter-home.js';
import { NUMBERS_ALPHA } from '../wizard/setup-support.js';

// Not shaped like any provider's key, so the repository scan stays clean.
const VALUE = 'placeholder-account-value-0007';

function target(adapter: AdapterDescriptor<string>, values: Record<string, string> = {}): AdapterDoctorTarget {
  return {
    receptionist: 'studio',
    displayName: 'Example Studio',
    adapter,
    dir: `receptionists/studio/adapters/${adapter.id}`,
    backend: memoryBackend(values),
    env: () => undefined,
  };
}

const missing = {
  receptionist: 'studio',
  adapter: 'numbers.alpha',
  level: 'fail',
  message: 'numbers.alpha: required secret missing: ACCOUNT_KEY',
  fix: 'Run the setup wizard for studio and enter ACCOUNT_KEY at the numbers.alpha step; it is kept in secrets.env in the Cardea home.',
};

describe('R0.5 doctor: required secrets (B6.17)', () => {
  it('required secret missing is a fail', async () => {
    // The adapter's own doctor says it is ready; the missing required value is still a fail, with the fix.
    const findings = await adapterFindings(target(NUMBERS_ALPHA));
    expect(findings).toEqual([missing, expect.objectContaining({ level: 'ok', message: 'numbers.alpha is ready' })]);

    // An empty value is no value.
    expect(await adapterFindings(target(NUMBERS_ALPHA, { 'studio/numbers.alpha/ACCOUNT_KEY': '' }))).toContainEqual(
      missing,
    );
    // Another receptionist's value, and an install default the adapter may not use, do not count.
    const elsewhere = await adapterFindings(
      target(NUMBERS_ALPHA, {
        'personal/numbers.alpha/ACCOUNT_KEY': VALUE,
        '_install/numbers.alpha/ACCOUNT_KEY': VALUE,
      }),
    );
    expect(elsewhere).toContainEqual(missing);
    expect(JSON.stringify(elsewhere)).not.toContain(VALUE);
  });

  it('a required secret that is set, and an optional one that is not, are no finding', async () => {
    // SIGNING_KEY is optional and unset; ACCOUNT_KEY is set.
    const findings = await adapterFindings(target(NUMBERS_ALPHA, { 'studio/numbers.alpha/ACCOUNT_KEY': VALUE }));
    expect(findings).toEqual([expect.objectContaining({ level: 'ok', message: 'numbers.alpha is ready' })]);
    expect(JSON.stringify(findings)).not.toContain(VALUE);
  });
});
