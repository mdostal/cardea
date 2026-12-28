// The stored public https address (PANT-2886). Settings own the write; only the public address service calls it.
import type { PublicAddressStore } from '../public-address/service.js';
import { openSystemStore } from '../store/system-store.js';

export const publicAddressStore: PublicAddressStore = {
  async read(home) {
    const store = await openSystemStore(home);
    try {
      return { ...(await store.installSettings()) };
    } finally {
      await store.close();
    }
  },
  async write(home, entries, via) {
    const store = await openSystemStore(home);
    try {
      for (const [key, value] of entries) await store.setInstallSetting(key, value, { surface: via });
    } finally {
      await store.close();
    }
  },
};
