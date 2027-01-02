import { respondingOf } from '../channels/autonomy.js';
// What a dispatch reads of a receptionist's settings (PANT-2939). It lives with the operations, which
// own the settings reads and writes: the dispatch engine is handed these and imports no settings module.
import { repliesExpireDaysOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import type { Store } from '../store/sqlite.js';

export const dispatchSettings = {
  connections: async (store: Store) => {
    const { document } = await readSettings(store);
    const line = document.adapters.channel;
    const number = line?.settings.numberE164;
    const account = document.adapters.numbers;
    return {
      channels: document.channels ?? [],
      responding: respondingOf(document),
      phone:
        line?.id === 'channel.phone-plivo' &&
        account?.id === 'numbers.plivo' &&
        typeof number === 'string' &&
        account.settings.e164 === number &&
        account.settings.numberId === number.slice(1)
          ? number
          : undefined,
    };
  },
  expireDays: async (store: Store) => repliesExpireDaysOf((await readSettings(store)).document),
  contactCheck: async (store: Store) => (await readSettings(store)).document.adapters.contact_check?.id,
};
