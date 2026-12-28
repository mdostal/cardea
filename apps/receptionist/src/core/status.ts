// The state of every receptionist, for `status.get`, `GET /api/v1/status` and the lines `start`
// prints (R0.5). Nothing is kept open between calls: each call reads the registry again, so a
// receptionist added or repaired while the service runs shows up on the next request.
import type { HomePath } from '../home/resolve.js';
import { readSyncState } from '../meetings/sync-state.js';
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
    const calendars = new Map<string, ReceptionistStatus['calendar']>();
    try {
      for (const slug of (await stores.loadAll()).ready) {
        const failing = (await readSyncState(await stores.get(slug)))?.failing;
        if (failing) calendars.set(slug, { state: 'failing', ...failing });
      }
    } finally {
      await stores.closeAll();
    }
    return (await registry.listReceptionists()).map(({ slug, brand, state, lastError }) => {
      if (state === 'blocked') return { slug, brand, state, reason: lastError ?? 'open_failed' };
      const calendar = calendars.get(slug);
      return { slug, brand, state, ...(calendar === undefined ? {} : { calendar }) };
    });
  } finally {
    await registry.close();
  }
}
