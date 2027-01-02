// Opens the dispatch engine of one receptionist over its own file (PANT-2939): for the operations and for
// the running service's timer. The settings it reads are the receptionist's connections, whether it
// may respond, and how long a held reply waits.
import { CONTACT_CHECK_NONE_ID, type ContactCheck, UNREACHABLE_CONTACT_CHECK } from '../contracts/contact-check.js';
import type { HomePath } from '../home/resolve.js';
import { openReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { dispatchDrivers, type MailComposer } from './drivers.js';
import { createDispatchEngine, type DispatchDeps, type DispatchEngine } from './service.js';

/** The settings the engine reads, handed in by the caller (the operations own the settings). */
export interface DispatchSettings {
  connections(store: Store): ReturnType<DispatchDeps['connections']>;
  expireDays(store: Store): Promise<number>;
  /** The contact check adapter the receptionist chose (PANT-4920), or undefined when none is chosen. */
  contactCheck(store: Store): Promise<string | undefined>;
}

export interface DispatchEnvironment {
  dial?: DispatchDeps['dial'];
  /** Prepares mail drafts; only the running service has it. */
  mail?: MailComposer | undefined;
  /** The webhook's network call; a test passes a fake. */
  fetch?: typeof fetch | undefined;
  now?: (() => Date) | undefined;
  /**
   * Opens the chosen contact check (PANT-4920); it throws when the adapter cannot be had. Without it a chosen
   * check is unreachable, so first messages wait: silence is never read as free.
   */
  contactCheck?: ((home: HomePath, slug: Slug, adapterId: string) => Promise<ContactCheck>) | undefined;
}

export async function withDispatch<T>(
  home: HomePath,
  slug: Slug,
  env: DispatchEnvironment,
  settings: DispatchSettings,
  fn: (engine: DispatchEngine, store: Store) => Promise<T>,
): Promise<T> {
  const file = await openReceptionistFile(home, slug);
  try {
    const chosen = await settings.contactCheck(file.store);
    const opener = env.contactCheck;
    const engine = createDispatchEngine({
      store: file.store,
      slug,
      dial: env.dial,
      drivers: dispatchDrivers(slug, file.store, env.mail),
      connections: () => settings.connections(file.store),
      expireDays: await settings.expireDays(file.store),
      ...(env.fetch === undefined ? {} : { fetch: env.fetch }),
      ...(env.now === undefined ? {} : { now: env.now }),
      ...(chosen === undefined || chosen === CONTACT_CHECK_NONE_ID
        ? {}
        : {
            contactCheck: async () => (opener === undefined ? UNREACHABLE_CONTACT_CHECK : opener(home, slug, chosen)),
          }),
    });
    return await fn(engine, file.store);
  } finally {
    await file.close();
  }
}
