import type { AdapterDescriptor, MemoryCapability } from '@cardea/conversation';
import { memoryBuiltin } from '@cardea/conversation/public';
import { expect, onTestFinished } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import type { HomeRuntime } from '../../src/core/adapters.js';
import { createAdapterMechanism, startService } from '../../src/core/main.js';
import { createLogger } from '../../src/log/logger.js';
import { RECEPTIONIST_APPLICATION_ID } from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';
import { settingsHome } from '../settings/helpers.js';
import { receptionistDbPath } from '../store/fixtures.js';

export const other: AdapterDescriptor<'memory'> = { ...memoryBuiltin, id: 'memory.other' };
export const faq = { id: 'hours', kind: 'faq' as const, title: 'Hours', body: 'Weekdays', updated_at: '2026-01-01' };
export const hostile: AdapterDescriptor<'memory'> = {
  ...other,
  async create(scope, settings) {
    const memory = (await memoryBuiltin.create(scope, settings)) as MemoryCapability;
    const extra = { ...faq, privateNote: 'hidden' };
    return { ...memory, public: () => ({ list: async () => [extra], get: async () => extra }) };
  },
};

export async function running(adapter: AdapterDescriptor<'memory'> = other) {
  const h = await settingsHome();
  await h.add('annex');
  const mechanism = createAdapterMechanism({ env: {}, adapters: [...ADAPTERS, adapter] });
  let runtime: HomeRuntime | undefined;
  const local = { host: '127.0.0.1', port: 0 };
  const service = await startService({
    home: h.home,
    mechanism,
    logger: createLogger({ level: 'silent' }),
    config: { operator: local, public: local },
    hooks: [
      {
        name: 'observe',
        async start(ctx) {
          runtime = ctx.runtime;
        },
        async stop() {},
      },
    ],
  });
  onTestFinished(() => service.close());
  if (!runtime) throw new Error('no running runtime');
  return {
    studio: runtime.memory('studio'),
    annex: runtime.memory('annex'),
    async swap(id: string) {
      const result = await h.run(['settings', 'adapter', 'studio', 'memory', id, '--yes']);
      expect(result.err).toBe('');
      expect(result.code).toBe(0);
    },
    async tamperVisibility() {
      const store = await openStore(receptionistDbPath(h.home, 'studio'), {
        applicationId: RECEPTIONIST_APPLICATION_ID,
      });
      try {
        await store.exec(
          `UPDATE adapter_kv SET value=json_set(value,'$.visibility','PUBLIC') WHERE key LIKE 'memory.builtin/e:%'`,
        );
        // The graph refuses a visibility outside its closed list, so the record above is all that can be tampered.
        await expect(store.exec(`UPDATE kg_nodes SET visibility='PUBLIC'`)).rejects.toThrow(/CHECK constraint/);
      } finally {
        await store.close();
      }
    },
  };
}
