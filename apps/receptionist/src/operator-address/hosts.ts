// The host names the operator listener's host guard accepts because of the operator address (D92): the
// stored address's host, and, on the check route only, the host of a check in progress. The stored
// setting is read from the system store in the background and cached, since the guard runs on every
// request and cannot wait on the store. `CARDEA_UI_HOSTS` stays an override on top of this.
import type { HomePath } from '../home/resolve.js';
import { systemStoreSettings } from '../settings/operator-address.js';
import { ADDRESS_CHECK_PREFIX, pendingCheckHost } from './check.js';
import { hostOf } from './port.js';
import { storedFrom } from './service.js';

const DEFAULT_MAX_AGE_MS = 2_000;

export interface OperatorHostsDeps {
  /** The stored install settings; the default reads the system store. */
  readStored?: (home: HomePath) => Promise<Record<string, string>>;
  maxAgeMs?: number;
  now?: () => number;
}

export function createOperatorHosts(home: HomePath, deps: OperatorHostsDeps = {}) {
  const readStored = deps.readStored ?? ((h: HomePath) => systemStoreSettings.read(h));
  const maxAgeMs = deps.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const now = deps.now ?? Date.now;
  let stored: string | undefined;
  let readAt = Number.NEGATIVE_INFINITY;
  let inflight: Promise<void> | undefined;

  const refresh = (): Promise<void> => {
    inflight ??= readStored(home)
      .then((settings) => {
        const url = storedFrom(settings).url;
        stored = url === undefined ? undefined : hostOf(url);
      })
      .catch(() => {
        stored = undefined;
      })
      .finally(() => {
        readAt = now();
        inflight = undefined;
      });
    return inflight;
  };

  return {
    /** Reads the stored address now; the listeners call it once before they accept requests. */
    refresh,
    /** The extra host names `request` may arrive with. */
    hosts(request: { url: string }): string[] {
      if (now() - readAt > maxAgeMs) void refresh();
      const names = stored === undefined ? [] : [stored];
      if (request.url.startsWith(ADDRESS_CHECK_PREFIX)) {
        const pending = pendingCheckHost(home, now());
        if (pending !== undefined) names.push(pending);
      }
      return names;
    },
  };
}

export type OperatorHosts = ReturnType<typeof createOperatorHosts>;
