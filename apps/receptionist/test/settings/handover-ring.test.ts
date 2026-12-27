// PANT-3653: where a caller is put through is one setting, the phone unless chosen otherwise. It does not
// disturb the wait, needs no approval, and an install that stored `push.handover` still reads.
import { describe, expect, it } from 'vitest';
import { handoverRingOf, handoverWaitSecondsOf } from '../../src/settings/schema.js';
import { cardea } from '../cli/helpers.js';
import { initialised } from '../control/ui/support.js';

async function shown(home: string) {
  const run = await cardea({ CARDEA_HOME: home }, 'settings', 'show', 'studio', '--json');
  expect(run.exitCode, run.err).toBe(0);
  const { settings } = JSON.parse(run.out) as { settings: { setting: string; value: unknown }[] };
  return (key: string) => settings.find((row) => row.setting === key)?.value;
}

describe('handover.ring', () => {
  it('is the phone until it is set, and each of the two keys keeps the other', async () => {
    const home = await initialised();
    const set = (key: string, value: string) => cardea({ CARDEA_HOME: home }, 'settings', 'set', 'studio', key, value);
    expect((await shown(home))('handover.ring')).toBe('phone');
    for (const [key, value] of [
      ['push.handover', 'true'],
      ['handover.ring', 'app_then_phone'],
      ['handover.wait_seconds', '30'],
      ['handover.ring', 'app'],
    ] as const) {
      const run = await set(key, value);
      expect(run.exitCode, run.err).toBe(0);
    }
    const now = await shown(home);
    expect(now('handover.ring')).toBe('app');
    expect(now('handover.wait_seconds')).toBe(30);
    expect(now('push.handover')).toBe(true);
    const refused = await set('handover.ring', 'fax');
    expect(refused.exitCode).not.toBe(0);
    expect(refused.err).toContain('phone, app, app_then_phone');
  });

  it('reads a document from before it, with the phone as the place', () => {
    const before = { push: { handover: true }, handover: { wait_seconds: 45 } };
    expect(handoverRingOf(before)).toBe('phone');
    expect(handoverWaitSecondsOf(before)).toBe(45);
    expect(handoverRingOf({})).toBe('phone');
  });
});
