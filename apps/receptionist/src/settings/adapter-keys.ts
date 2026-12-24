// Stores the keys a signed-in person typed in the browser for one adapter of one receptionist (PANT-3412, D110):
// the phone carrier, the calendar, a meeting joiner or a channel. They go where the setup wizard puts them, under
// the receptionist's own scope, so the service and `cardea doctor` read them as if typed at the terminal.
// A settings write, so it lives here; the browser route gets it handed in by `core/main.ts`.
import { assertSecretValue, secretKey } from '@cardea/conversation';
import { createLocalSecretBackend } from '../adapters/secrets-local.js';
import type { HomePath } from '../home/resolve.js';

export type SaveAdapterKeys = (
  home: HomePath,
  slug: string,
  adapterId: string,
  keys: ReadonlyMap<string, string>,
) => Promise<void>;

/** Writes every key, or none: a key the store refuses stops the run before anything is written. */
export const saveAdapterKeys: SaveAdapterKeys = async (home, slug, adapterId, keys) => {
  const backend = createLocalSecretBackend({ home, env: {} });
  const named = [...keys].map(([name, value]) => [secretKey(slug, adapterId, name), value] as const);
  for (const [, value] of named) assertSecretValue(value);
  for (const [key, value] of named) await backend.write(key, value);
};
