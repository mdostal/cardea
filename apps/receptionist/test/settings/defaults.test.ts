import { describe, expect, it } from 'vitest';
import { CAPABILITY_IDS } from '../../src/capabilities.js';
import { TYPE_PRESETS } from '../../src/settings/presets.js';
import { RECOMMENDED_ORDERS, TYPE_IDS } from '../../src/settings/schema.js';
import { settingsHome } from './helpers.js';

describe('R0.15 settings: defaults (B5.1)', () => {
  it('defaults for a new receptionist', async () => {
    const h = await settingsHome();
    await h.add('everything', 'full');
    await h.add('team', 'internal-call-centre');
    await h.add('screener', 'cautious-screener');

    const expected = {
      studio: 'incoming-calls',
      everything: 'full',
      team: 'internal-call-centre',
      screener: 'cautious-screener',
    } as const;
    expect(Object.values(expected).sort()).toEqual([...TYPE_IDS].sort());
    for (const [name, type] of Object.entries(expected)) {
      const { document, revision } = await h.stored(name);
      const preset = TYPE_PRESETS[type];
      expect(document, name).toEqual({
        settings_version: 1,
        // Level, type and rules come from the type.
        type,
        level: preset.level,
        // Never from the type: a person turns responding on.
        response_rules: { version: 1, may_respond: false },
        recording: { audio_default: null, per_call_override: true, announce: true },
        safety: { rules_version: 1, operator_segments: [] },
        adapters: Object.fromEntries(
          CAPABILITY_IDS.map((capability) => [
            capability,
            capability === 'memory' && preset.memory !== null ? { id: preset.memory, settings: {} } : null,
          ]),
        ),
        // The order of the ways into each meeting service (PANT-4311); one from before has none of its own.
        meetings: { orders: RECOMMENDED_ORDERS },
      });
      expect(revision, name).toBe('1');
    }

    expect(TYPE_PRESETS['incoming-calls'].level).toBe('basic');
    expect(TYPE_PRESETS.full.level).toBe('responding');
    expect(TYPE_PRESETS['internal-call-centre'].level).toBe('responding');
    // Memory is memory.builtin and every other capability is null...
    const adapters = (name: string) =>
      h.stored(name).then((s) => (s.document as { adapters: Record<string, unknown> }).adapters);
    for (const name of ['studio', 'everything']) {
      const chosen = Object.entries(await adapters(name)).filter(([, choice]) => choice !== null);
      expect(chosen, name).toEqual([['memory', { id: 'memory.builtin', settings: {} }]]);
    }
    // ...except for the type whose setup asks which memory to use: nothing is defaulted there.
    expect(Object.values(await adapters('team')).every((choice) => choice === null)).toBe(true);
  });
});
