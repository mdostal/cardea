import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { checkStoredSettings, createSettingsChooser } from '../../src/settings/service.js';
import { openStore } from '../../src/store/sqlite.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { receptionistDbPath, slug } from '../store/fixtures.js';
import { memoryAdapter, onCleanup, settingsHome } from './helpers.js';

describe('R0.15 settings: blocked receptionist (B5.6)', () => {
  it('unknown adapter blocks only that receptionist', async () => {
    const h = await settingsHome();
    await h.add('personal');
    await h.add('third');
    const { registry } = h.mechanism;
    expect(await checkStoredSettings(h.home, registry)).toEqual({
      ready: [slug('studio'), slug('personal'), slug('third')],
      blocked: [],
    });

    // Settings written by a build that had an adapter this one does not.
    const file = await openStore(receptionistDbPath(h.home, 'personal'));
    const stored = (await h.stored('personal')).document as { adapters: Record<string, unknown> };
    stored.adapters.memory = { id: 'memory.gone', settings: {} };
    await file.run('update settings set document = ? where singleton = 1', [JSON.stringify(stored)]);
    // And one whose stored document is not a settings document at all.
    const broken = await openStore(receptionistDbPath(h.home, 'third'));
    await broken.run('update settings set document = ? where singleton = 1', ['{"level":"everything"}']);
    await broken.close();

    // The service starts: only the receptionists with bad settings are blocked.
    expect(await checkStoredSettings(h.home, registry)).toEqual({
      ready: [slug('studio')],
      blocked: [
        { slug: slug('personal'), lastError: 'settings_invalid: unknown adapter memory.gone' },
        { slug: slug('third'), lastError: 'settings_invalid: document' },
      ],
    });
    const system = await openSystemStore(h.home);
    onCleanup(() => system.close());
    const state = async (name: string) => {
      const row = await system.getReceptionist(slug(name));
      return [row?.state, row?.lastError];
    };
    expect(await state('studio')).toEqual(['ready', null]);
    expect(await state('personal')).toEqual(['blocked', 'settings_invalid: unknown adapter memory.gone']);
    expect((await state('personal'))[1]).not.toContain(h.home);
    expect((await system.listSystemAudit()).filter((entry) => entry.kind === 'receptionist_blocked')).toHaveLength(2);

    // The neighbour still resolves its adapters and still takes changes.
    const chooser = createSettingsChooser(h.home);
    onCleanup(() => chooser.close());
    expect(await chooser.choose('studio', 'memory')).toEqual({
      adapterId: 'memory.builtin',
      settings: {},
      revision: 1,
    });
    expect((await h.run(['settings', 'set', 'studio', 'type', 'full'])).code).toBe(0);
    // On a service that resolves from settings, the neighbour is served and the blocked one is not.
    const serving = createAdapterMechanism({
      env: {},
      adapters: [...ADAPTERS, memoryAdapter('memory.builtin'), memoryAdapter('memory.other')],
      choose: (scopeId, capability) => chooser.choose(scopeId, capability),
    });
    const runtime = serving.open(h.home);
    onCleanup(() => runtime.close());
    expect(await runtime.resolver.get('studio', 'memory')).toMatchObject({ ok: true, adapterId: 'memory.builtin' });
    expect(await runtime.resolver.get('personal', 'memory')).toEqual({
      ok: false,
      reason: 'memory unavailable in personal: adapter memory.gone is not registered',
    });

    // Once the cause is gone, the next start sets it back to ready.
    stored.adapters.memory = { id: 'memory.other', settings: {} };
    await file.run('update settings set document = ? where singleton = 1', [JSON.stringify(stored)]);
    await file.close();
    expect(await checkStoredSettings(h.home, registry)).toEqual({
      ready: [slug('studio'), slug('personal')],
      blocked: [{ slug: slug('third'), lastError: 'settings_invalid: document' }],
    });
    expect(await state('personal')).toEqual(['ready', null]);
  });
});
