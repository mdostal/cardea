import { respondingOf } from '../channels/autonomy.js';
// What a dispatch reads of a receptionist's settings (PANT-2939). It lives with the operations, which
// own the settings reads and writes: the dispatch engine is handed these and imports no settings module.
import { repliesExpireDaysOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import type { Store } from '../store/sqlite.js';

export const dispatchSettings = {
  connections: async (store: Store) => {
    const {document} = await readSettings(store);
    const line = document.adapters.channel;
    const number = line?.settings.numberE164;
    return {channels:document.channels??[],responding:respondingOf(document), phone: line?.id==='channel.phone-plivo' && document.adapters.numbers?.id==='numbers.plivo' && typeof number==='string' ? number : undefined};
  },
  expireDays: async (store: Store) => repliesExpireDaysOf((await readSettings(store)).document),
};
