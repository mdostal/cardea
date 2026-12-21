// Install-level address persistence is owned by settings. Only the approved operation and
// terminal wizard use the write side of this port.
import type { OperatorAddressStore } from '../operator-address/service.js';
import { openSystemStore } from '../store/system-store.js';

export const systemStoreSettings: OperatorAddressStore = {
  async read(home) {
    const store = await openSystemStore(home);
    try {
      return { ...(await store.installSettings()) };
    } finally {
      await store.close();
    }
  },
  async write(home, entries, by) {
    const store = await openSystemStore(home);
    try {
      for (const [key, value] of entries) await store.setInstallSetting(key, value, { surface: by.via });
    } finally {
      await store.close();
    }
  },
};
