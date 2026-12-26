// A Flayr read key a signed-in person pastes on the Characters screen (PANT-3536), for when Flayr cannot start a
// device link. Trust rules, as for a linked key (D112):
// - the key is tried with one read of the character list before it is kept; a refused key is not stored;
// - Flayr's whoami says what the key may do; a key that can do more than read is kept only once the person says so;
// - the key goes to the install's secret store and nowhere else: no return value, log line or error message holds it.
import { Secret } from '@cardea/conversation';
import { listFlayr } from '../adapters/character/flayr.js';
import { FlayrCannotExportError, flayrKeyScopes } from '../adapters/character/flayr-http.js';
import type { HomePath } from '../home/resolve.js';
import { flayrBaseUrl, storeFlayrKey } from './flayr-account.js';

/** Where Flayr makes keys. */
export const FLAYR_KEYS_PAGE = 'https://flayr.social/developers';

/** A key that was not kept. The message is ours and never quotes Flayr's answer or the key. */
export class FlayrKeyError extends Error {
  override name = 'FlayrKeyError';
}

export type FlayrKeyResult =
  | { stored: true; characters: number }
  /** Flayr says the key can do more than read; nothing was stored. `scopes` are Flayr's names for it. */
  | { stored: false; wide: true; scopes: string[] };

/** True for a scope that only reads: `read`, or one ending in `:read`. */
const readsOnly = (scope: string) => scope === 'read' || scope.endsWith(':read');

/**
 * Tries `key` with one read of the character list and, when it works and only reads (or `wide` says go on),
 * stores it as the install's one Flayr key. `base` defaults to the `flayr.base_url` setting of `home`.
 */
export async function connectFlayrKey(
  home: HomePath,
  key: string,
  opts: { wide?: boolean; base?: string } = {},
): Promise<FlayrKeyResult> {
  const base = opts.base ?? (await flayrBaseUrl(home));
  let characters: number;
  try {
    characters = (await listFlayr(Secret.of(key), base)).length;
  } catch (error) {
    if (error instanceof FlayrCannotExportError)
      throw new FlayrKeyError('Flayr is not answering this key right now. Nothing was stored. Try again later.');
    throw new FlayrKeyError(
      `Flayr refused this key, so nothing was stored. Copy it again, or make a read key at ${FLAYR_KEYS_PAGE}.`,
    );
  }
  if (opts.wide !== true) {
    const scopes = await flayrKeyScopes(key, base);
    if (scopes !== undefined && !scopes.every(readsOnly)) return { stored: false, wide: true, scopes };
  }
  await storeFlayrKey(home, key);
  return { stored: true, characters };
}
