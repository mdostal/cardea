// An install as a version before 0.1.3 left it when it used the free changing link (D264): the choice, and
// the address of its last start.
import type { HomePath } from '../../src/home/resolve.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { REMOVED_PROVIDER } from '../../src/tunnel/port.js';

export const OLD_LINK_ADDRESS = 'https://last-start.example.test';

export async function asLeftByTheChangingLink(home: HomePath): Promise<void> {
  const system = await openSystemStore(home);
  try {
    // The address first: written while the choice is already the old link, it would count as a new own address.
    await system.setInstallSetting('public_base_url', OLD_LINK_ADDRESS, {});
    await system.setInstallSetting('tunnel.provider', REMOVED_PROVIDER, {});
  } finally {
    await system.close();
  }
}
