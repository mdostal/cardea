// How many calls the phone account of a receptionist holds at once, where that decides about a meeting (PANT-4256):
// on a Plivo line that may call meetings. Everybody else's meetings take none of them, and the setting is not read.
import { installGoogle } from '../adapters/calendar/google/install.js';
import type { HomePath } from '../home/resolve.js';
import { dialInAllowed } from '../meetings/joiners.js';
import { installPhoneCallsAtOnce, openInstalledRegistry } from '../settings/install.js';
import type { SettingsDocument } from '../settings/schema.js';

export async function phoneCallsAtOnce(home: HomePath): Promise<number> {
  const registry = await openInstalledRegistry(home);
  try {
    return installPhoneCallsAtOnce(await registry.installSettings());
  } finally {
    await registry.close();
  }
}

export const callsAtOnceOf = async (home: HomePath, document: SettingsDocument): Promise<number | undefined> =>
  document.adapters.channel?.id === 'channel.phone-plivo' && dialInAllowed(document)
    ? phoneCallsAtOnce(home)
    : undefined;

/** What the join rules need of the install: the calls of its phone account, and the Google account it is connected to. */
export async function joinFactsOf(
  home: HomePath,
  document: SettingsDocument,
): Promise<{ callsAtOnce: number | undefined; account: string | null }> {
  const { account } = await installGoogle(home).catch(() => ({ account: null }));
  return { callsAtOnce: await callsAtOnceOf(home, document), account };
}
