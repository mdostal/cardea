// The install settings of `cardea update` (PANT-3318), written here so the settings keep one home
// (B5.24): update/services.ts reaches them only through this module, and only the update operations
// call it. The keys are listed in update/services.ts.
import type { HomePath } from '../home/resolve.js';
import type { AuditSurface } from '../log/audit.js';
import { openSystemStore } from '../store/system-store.js';

/** Stores one `update.*` install setting; `surface` names who changed it, absent for the timer. */
export async function storeUpdateSetting(
  home: HomePath,
  key: `update.${string}`,
  value: string,
  surface?: AuditSurface,
): Promise<void> {
  const registry = await openSystemStore(home);
  try {
    await registry.setInstallSetting(key, value, surface === undefined ? {} : { surface });
  } finally {
    await registry.close();
  }
}
