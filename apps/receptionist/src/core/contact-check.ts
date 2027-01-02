// Opens a receptionist's chosen contact check for the dispatch engine (PANT-4920). Like the outreach guard, it
// throws when the resolver does not hand back exactly the chosen adapter; the engine reads that as unreachable.
import { CONTACT_CHECK_CAPABILITY, CONTACT_CHECK_NONE_ID, type ContactCheck } from '../contracts/contact-check.js';
import type { HomePath } from '../home/resolve.js';
import { readSettings } from '../settings/service.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import type { HomeRuntime } from './adapters.js';

async function resolveIn(runtime: HomeRuntime, slug: string, adapterId: string): Promise<ContactCheck> {
  const result = await runtime.resolver.get(slug, CONTACT_CHECK_CAPABILITY);
  if (!result.ok || result.adapterId !== adapterId) throw new Error('Contact check unavailable');
  return result.instance as ContactCheck;
}

/** For the running service: the check of its own open home. */
export function contactCheckIn(runtime: () => HomeRuntime) {
  return (_home: HomePath, slug: Slug, adapterId: string): Promise<ContactCheck> =>
    resolveIn(runtime(), slug, adapterId);
}

/** For a process without an open home (the CLI): each question opens the home and closes it after. */
export function contactCheckPerCall(open: (home: HomePath) => HomeRuntime) {
  return async (home: HomePath, slug: Slug, adapterId: string): Promise<ContactCheck> => {
    const use = async <T>(fn: (check: ContactCheck) => Promise<T>): Promise<T> => {
      const runtime = open(home);
      try {
        return await fn(await resolveIn(runtime, slug, adapterId));
      } finally {
        await runtime.close();
      }
    };
    return { check: (who) => use((c) => c.check(who)), hold: (who, hold) => use((c) => c.hold(who, hold)) };
  };
}

/**
 * For the check before sending: the check the receptionist chose in its settings, or undefined when it chose none.
 * Throws when one is chosen but cannot be had, so the first message is held.
 */
export async function chosenContactCheck(
  runtime: (() => HomeRuntime) | undefined,
  slug: string,
  store: Store,
): Promise<ContactCheck | undefined> {
  const choice = (await readSettings(store)).document.adapters.contact_check;
  if (!choice || choice.id === CONTACT_CHECK_NONE_ID) return undefined;
  if (runtime === undefined) throw new Error('Contact check unavailable');
  return resolveIn(runtime(), slug, choice.id);
}
