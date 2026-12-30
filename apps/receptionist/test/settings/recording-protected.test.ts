import type { RecordingControl } from '@cardea/conversation';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { operations } from '../../src/operations/index.js';
import { isScriptable } from '../../src/operations/registry.js';
import { slug } from '../store/fixtures.js';
import { CLI, OS_USER, settingsHome, snapshot } from './helpers.js';

type Recording = { audio_default: boolean | null; per_call_override: boolean; announce: boolean };

const recording = async (h: Awaited<ReturnType<typeof settingsHome>>, name = 'studio') =>
  ((await h.stored(name)).document as { recording: Recording }).recording;

describe('R0.15 settings: protected recording changes (B5.27)', () => {
  it('recording changes are protected and audited', async () => {
    const h = await settingsHome();
    await h.add('other');
    const before = await snapshot(h);
    const other = await snapshot(h, 'other');
    const refusal = /A person must confirm this in an interactive terminal; --yes does not apply\.\n$/;

    // Every recording key, whatever the value: a script cannot change it, with or without --yes.
    for (const [key, value] of [
      ['recording.audio_default', 'true'],
      ['recording.audio_default', 'false'],
      ['recording.per_call_override', 'false'],
      ['recording.announce', 'false'],
      ['recording.wording', 'short'],
    ] as const) {
      const argv = ['settings', 'set', 'studio', key, value];
      for (const attempt of [argv, [...argv, '--yes']]) {
        const result = await h.run(attempt);
        expect(result.code, attempt.join(' ')).toBe(1);
        expect(result.err, attempt.join(' ')).toMatch(refusal);
      }
      const operation = operations.get('settings.set')?.confirm;
      const input = { slug: 'studio', key, value };
      expect(operation?.required(input), key).toBe(true);
      expect(operation && isScriptable(operation, input), key).toBe(false);
      // Nor can the service be called around the prompt.
      for (const by of [CLI, { ...CLI, confirmedVia: 'yes-flag' as const }]) {
        expect(await h.service.setSetting(h.home, { slug: slug('studio'), key, value }, by)).toEqual({
          ok: false,
          reason: `changing ${key} needs a person to confirm it in an interactive terminal; nothing changed.`,
        });
      }
    }
    // A person who says no changes nothing either.
    const declined = await h.run(['settings', 'set', 'studio', 'recording.audio_default', 'false'], {
      confirm: async () => false,
    });
    expect(declined.err).toBe('error: Cancelled; nothing changed.\n');
    expect(await snapshot(h)).toEqual(before);

    // Confirmed by a person at the prompt: changed, and audited with from, to and how it was confirmed.
    const asked: string[] = [];
    const confirm = async (description: string) => {
      asked.push(description);
      return true;
    };
    const set = (key: string, value: string) => h.run(['settings', 'set', 'studio', key, value], { confirm });
    expect((await set('recording.audio_default', 'false')).code).toBe(0);
    expect((await set('recording.per_call_override', 'false')).code).toBe(0);
    expect((await set('recording.audio_default', 'unset')).code).toBe(0);
    expect(asked[0]).toBe('Change how calls with studio are recorded or announced.');
    expect(await recording(h)).toEqual({ audio_default: null, per_call_override: false, announce: true });

    const row = (setting_key: string, from_value: string, to_value: string) => ({
      kind: 'settings_changed',
      actor: 'operator',
      setting_key,
      from_value,
      to_value,
      surface: 'cli',
      os_user: OS_USER,
      confirmed_via: 'prompt',
      seeded: null,
    });
    expect((await h.audit('studio')).filter((entry) => entry.seeded === null)).toEqual([
      row('recording.audio_default', 'not_chosen', 'false'),
      row('recording.per_call_override', 'true', 'false'),
      row('recording.audio_default', 'false', 'not_chosen'),
    ]);
    // The other receptionist is untouched.
    expect(await snapshot(h, 'other')).toEqual(other);

    // The only recording control on the conversation side is the stop port (B4.36).
    expectTypeOf<keyof RecordingControl>().toEqualTypeOf<'stop'>();
  });
});
