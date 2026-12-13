// The state of every receptionist, for `status.get`, `GET /api/v1/status` and the lines `start`
// prints (R0.5). Nothing is kept open between calls: each call reads the registry again, so a
// receptionist added or repaired while the service runs shows up on the next request.
import type { HomePath } from '../home/resolve.js';
import type { ReceptionistStatus } from '../operations/types.js';
import { ReceptionistStores } from '../store/receptionist-store.js';
import { openSystemStore } from '../store/system-store.js';
import { isInitialised, notInitialised } from './init.js';

/**
 * Opens and migrates each registered receptionist in turn and closes it again. One that cannot
 * open is set to `blocked` in the registry with a path-free reason and reported that way; the
 * others are unaffected (D10). Throws, naming `cardea init`, on a home that holds no instance.
 */
export async function receptionistStatus(home: HomePath): Promise<ReceptionistStatus[]> {
  if (!isInitialised(home)) throw new Error(notInitialised(home));
  const registry = await openSystemStore(home);
  try {
    const stores = new ReceptionistStores(home, registry);
    try {
      await stores.loadAll();
    } finally {
      await stores.closeAll();
    }
    return (await registry.listReceptionists()).map(({ slug, brand, state, lastError }) =>
      state === 'blocked' ? { slug, brand, state, reason: lastError ?? 'open_failed' } : { slug, brand, state },
    );
  } finally {
    await registry.close();
  }
}
