// B5.5: a change made by the CLI, through its own connections, is seen by the next request of a
// service that is already running. The service resolves adapters through the settings chooser; the
// settings revision is what tells the resolver to build a new instance.
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { createSettingsChooser } from '../../src/settings/service.js';
import { memoryAdapter, onCleanup, settingsHome } from '../settings/helpers.js';

describe('R0.15 settings: a running service follows the settings revision (B5.5)', () => {
  it('running service sees a CLI change', async () => {
    const h = await settingsHome();
    await h.add('personal');

    // The running service: one chooser and one resolver, opened once and kept open.
    const chooser = createSettingsChooser(h.home);
    onCleanup(() => chooser.close());
    const service = createAdapterMechanism({
      env: {},
      adapters: [...ADAPTERS, memoryAdapter('memory.builtin'), memoryAdapter('memory.other')],
      choose: (scopeId, capability) => chooser.choose(scopeId, capability),
    });
    const runtime = service.open(h.home);
    onCleanup(() => runtime.close());
    const memory = (name: string) => runtime.resolver.get(name, 'memory');

    const first = await memory('studio');
    expect(first).toMatchObject({ ok: true, adapterId: 'memory.builtin' });
    const neighbour = await memory('personal');
    expect(await chooser.forReceptionist('studio')).toMatchObject({ revision: 1 });
    // While nothing changes, requests share the instance.
    expect(await memory('studio')).toEqual(first);
    expect(((await memory('studio')) as { instance: unknown }).instance).toBe(
      (first as { instance: unknown }).instance,
    );

    // A change through the CLI while the service runs.
    expect((await h.run(['settings', 'adapter', 'studio', 'memory', 'memory.other', '--yes'])).code).toBe(0);

    // The next request for that receptionist sees it: a new revision and the new adapter.
    expect(await chooser.forReceptionist('studio')).toMatchObject({
      revision: 2,
      adapters: { memory: { id: 'memory.other', settings: {} } },
    });
    const second = await memory('studio');
    expect(second).toMatchObject({ ok: true, adapterId: 'memory.other' });
    expect((second as { instance: unknown }).instance).not.toBe((first as { instance: unknown }).instance);

    // Any settings change bumps the revision, and the next request reads it.
    expect((await h.run(['settings', 'set', 'studio', 'level', 'responding', '--yes'])).code).toBe(0);
    expect(await chooser.forReceptionist('studio')).toMatchObject({ revision: 3 });
    expect((await h.run(['settings', 'adapter', 'studio', 'memory', 'none', '--yes'])).code).toBe(0);
    expect(await chooser.choose('studio', 'memory')).toBeNull();
    expect(await memory('studio')).toMatchObject({ ok: false });

    // A scope that is not a receptionist has no settings; the neighbour's are untouched.
    expect(await chooser.choose('_install', 'memory')).toBeNull();
    expect(await chooser.forReceptionist('personal')).toMatchObject({
      revision: 1,
      adapters: { memory: { id: 'memory.builtin', settings: {} } },
    });
    expect(((await memory('personal')) as { instance: unknown }).instance).toBe(
      (neighbour as { instance: unknown }).instance,
    );
  });
});
