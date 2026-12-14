// Linking chat accounts to phones in the running service (channels plan 4.4): one `Pairing` per
// receptionist, over its own file, shared by its text channels (which issue codes) and its phone
// channel (which takes them). Files are opened for the moment of one read or one change, so nothing
// here holds a lock a live call could wait for.
import type { Clock } from '@cardea/conversation';
import type { Pairing } from '../channels/pairing.js';
import type { HomePath } from '../home/resolve.js';
import { createPairing } from '../knowledge/pairing.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import { openReceptionistFile, type ReceptionistStore, readReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';

export interface PairingSideDeps {
  home: HomePath;
  clock: Clock;
  /** Whether `identity.self_pairing` of this receptionist is on as stored now. */
  enabled(slug: Slug): Promise<boolean>;
  /** Tells the operator, on the channels that get notices. */
  notify?(slug: Slug, text: string): Promise<void>;
  warn(slug: string, error: unknown, message: string): void;
}

/** The pairing of each receptionist of one home; the same one on every call with the same slug. */
export function createPairingSide(deps: PairingSideDeps): (slug: Slug) => Pairing {
  const { home, clock, notify } = deps;
  const bySlug = new Map<Slug, Pairing>();

  const opened = async <T>(slug: Slug, fn: (store: ReceptionistStore) => Promise<T>): Promise<T> => {
    const { store, close } = await openReceptionistFile(home, slug);
    try {
      return await fn(store);
    } finally {
      await close();
    }
  };

  return (slug) => {
    const held = bySlug.get(slug);
    if (held !== undefined) return held;
    let salt: Promise<string> | undefined;
    const pairing = createPairing({
      slug,
      clock,
      store: {
        read: (fn) => readReceptionistFile(home, slug, fn),
        change: (fn) => opened(slug, (store) => store.transaction((tx) => fn(tx, store.receptionistId))),
      },
      enabled: () => deps.enabled(slug),
      salt() {
        salt ??= opened(slug, ensureContactSalt).catch((error: unknown) => {
          salt = undefined;
          throw error;
        });
        return salt;
      },
      ...(notify === undefined ? {} : { notify: (text) => notify(slug, text) }),
      warn: (error, message) => deps.warn(slug, error, message),
    });
    bySlug.set(slug, pairing);
    return pairing;
  };
}
