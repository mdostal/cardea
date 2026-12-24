// The one Flayr account of an install (S20): its read key lives in the install's secrets, not a
// receptionist's. A key stored per receptionist before S20 moves there the first time it is needed.
// Only presence leaves this module; the value goes to the Flayr reader and nowhere else.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { INSTALL_SCOPE, type SecretBackend, secretKey } from '@cardea/conversation';
import { FLAYR, FLAYR_KEY } from '../adapters/character/flayr.js';
import { DEFAULT_FLAYR_BASE_URL } from '../adapters/character/flayr-http.js';
import { createLocalSecretBackend } from '../adapters/secrets-local.js';
import type { HomePath } from '../home/resolve.js';
import { installFlayrBaseUrl } from '../settings/install.js';
import { INSTANCE_DB, openSystemStore } from '../store/system-store.js';
import { receptionistSlugs } from './library.js';

/** Where the install's Flayr key is stored. */
export const FLAYR_INSTALL_KEY = secretKey(INSTALL_SCOPE, FLAYR, FLAYR_KEY);

const backendOf = (home: HomePath): SecretBackend => createLocalSecretBackend({ home, env: {} });

/**
 * Moves a key stored for a receptionist before S20 to the install, once: the first receptionist (by
 * name) that holds one gives it. Copies equal to it are removed; a receptionist with another key
 * keeps its own, which still wins for that receptionist.
 */
async function migrate(home: HomePath, backend: SecretBackend): Promise<string | undefined> {
  const held: Array<{ slug: string; value: string }> = [];
  for (const slug of [...receptionistSlugs(home)].sort()) {
    const value = await backend.read(secretKey(slug, FLAYR, FLAYR_KEY));
    if (value !== undefined) held.push({ slug, value });
  }
  const first = held[0];
  if (first === undefined) return undefined;
  await backend.write(FLAYR_INSTALL_KEY, first.value);
  for (const { slug, value } of held) {
    if (value === first.value) await backend.remove(secretKey(slug, FLAYR, FLAYR_KEY));
  }
  return first.value;
}

/** The install's Flayr key, moving a receptionist's older one there first; undefined when none is held. */
export async function readFlayrKey(home: HomePath): Promise<string | undefined> {
  const backend = backendOf(home);
  return (await backend.read(FLAYR_INSTALL_KEY)) ?? (await migrate(home, backend));
}

/** The key one receptionist reads Flayr with: its own older key when it kept one, else the install's. */
export async function readFlayrKeyFor(home: HomePath, slug: string): Promise<string | undefined> {
  const own = await backendOf(home).read(secretKey(slug, FLAYR, FLAYR_KEY));
  return own ?? (await readFlayrKey(home));
}

/** True when the install holds a Flayr key (its own or a receptionist's older one). Writes nothing. */
export async function flayrLinked(home: HomePath): Promise<boolean> {
  const backend = backendOf(home);
  if ((await backend.read(FLAYR_INSTALL_KEY)) !== undefined) return true;
  for (const slug of receptionistSlugs(home)) {
    if ((await backend.read(secretKey(slug, FLAYR, FLAYR_KEY))) !== undefined) return true;
  }
  return false;
}

/** Stores the install's Flayr key; the caller has checked it is one printable line. */
export async function storeFlayrKey(home: HomePath, value: string): Promise<void> {
  await backendOf(home).write(FLAYR_INSTALL_KEY, value);
}

/** Removes every Flayr key of the install, its own and the receptionists' older ones, so none comes back. */
export async function removeFlayrKeys(home: HomePath): Promise<void> {
  const backend = backendOf(home);
  await backend.remove(FLAYR_INSTALL_KEY);
  for (const slug of receptionistSlugs(home)) await backend.remove(secretKey(slug, FLAYR, FLAYR_KEY));
}

/** The `flayr.base_url` install setting, Flayr itself when unset or when the home holds no instance yet. */
export async function flayrBaseUrl(home: HomePath): Promise<string> {
  if (!existsSync(join(home, INSTANCE_DB))) return DEFAULT_FLAYR_BASE_URL;
  const store = await openSystemStore(home);
  try {
    return installFlayrBaseUrl(await store.installSettings());
  } finally {
    await store.close();
  }
}
