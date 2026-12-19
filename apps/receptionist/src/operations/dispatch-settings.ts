// What a dispatch reads of a receptionist's settings (PANT-2939). It lives with the operations, which
// own the settings reads and writes: the dispatch engine is handed these and imports no settings module.
import { repliesExpireDaysOf } from '../settings/schema.js';
import { readSettings, storedMailConnections } from '../settings/service.js';
import type { Store } from '../store/sqlite.js';

export const dispatchSettings = {
  connections: (store: Store) => storedMailConnections(store),
  expireDays: async (store: Store) => repliesExpireDaysOf((await readSettings(store)).document),
};
