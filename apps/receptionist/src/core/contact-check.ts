// Opens a receptionist's chosen contact check for the dispatch engine (PANT-4920). Like the outreach guard, it
// throws when the resolver does not hand back exactly the chosen adapter; the engine reads that as unreachable.
import { CONTACT_CHECK_CAPABILITY, type ContactCheck } from '../contracts/contact-check.js';
import type { HomePath } from '../home/resolve.js';
import type { Slug } from '../store/slug.js';
import type { HomeRuntime } from './adapters.js';

async function resolveIn(runtime: HomeRuntime, slug: Slug, adapterId: string): Promise<ContactCheck> {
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
