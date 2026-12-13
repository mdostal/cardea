// M5.72: a memory adapter that cannot erase one person refuses before anything is changed.
import type { AdapterDescriptor, MemoryCapability } from '@cardea/conversation';
import { memoryBuiltin } from '@cardea/conversation/public';
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { call, localRecording, PHONE, rig, rows } from './support.js';

const keepsAll: AdapterDescriptor<'memory'> = {
  ...memoryBuiltin,
  id: 'memory.keeps-all',
  async create(scope, settings) {
    const { forget: _forget, ...memory } = (await memoryBuiltin.create(scope, settings)) as MemoryCapability;
    return { ...memory, features: () => ({ ...memory.features(), erase: false }) };
  },
};

describe('contacts.forget with an adapter that cannot erase (M5.72)', () => {
  it('all or nothing', async () => {
    const r = await rig({ adapters: { env: {}, adapters: [...ADAPTERS, keepsAll] } });
    await call(r, 1, PHONE, { message: true, recordingId: 'RElocal' });
    localRecording(r, 'RElocal.wav');
    const chosen = await r.cli(['settings', 'adapter', 'studio', 'memory', 'memory.keeps-all', '--yes']);
    expect(chosen.err).toBe('');

    const { err, code, asked } = await r.cli(['contacts', 'forget', 'studio', '--phone', PHONE]);
    expect(code).toBe(1);
    expect(err).toContain('memory.keeps-all cannot erase one person, so nothing was changed');
    expect(asked).toEqual([]);
    expect(await rows(r, 'calls')).toBe(1);
    expect(await rows(r, 'call_turns')).toBe(2);
    expect(await rows(r, 'messages')).toBe(1);
    expect(await r.store.all("select 1 from audit_log where kind = 'contact_erased'")).toEqual([]);
    expect(await r.store.get("select 1 from meta where key = 'erase_pending'")).toBeUndefined();
  });
});
