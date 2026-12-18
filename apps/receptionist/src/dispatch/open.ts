// Opens the dispatch engine of one receptionist over its own file (PANT-2939): for the operations and for
// the running service's timer. The settings it reads are the receptionist's connections, whether it
// may respond, and how long a held reply waits.
import type { HomePath } from '../home/resolve.js';
import { repliesExpireDaysOf } from '../settings/schema.js';
import { readSettings, storedMailConnections } from '../settings/service.js';
import { openReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { dispatchDrivers, type MailComposer } from './drivers.js';
import { createDispatchEngine, type DispatchEngine } from './service.js';

export interface DispatchEnvironment {
  /** Prepares mail drafts; only the running service has it. */
  mail?: MailComposer | undefined;
  /** The webhook's network call; a test passes a fake. */
  fetch?: typeof fetch | undefined;
  now?: (() => Date) | undefined;
}

export async function withDispatch<T>(
  home: HomePath,
  slug: Slug,
  env: DispatchEnvironment,
  fn: (engine: DispatchEngine, store: Store) => Promise<T>,
): Promise<T> {
  const file = await openReceptionistFile(home, slug);
  try {
    const { document } = await readSettings(file.store);
    const engine = createDispatchEngine({
      store: file.store,
      slug,
      drivers: dispatchDrivers(slug, file.store, env.mail),
      connections: () => storedMailConnections(file.store),
      expireDays: repliesExpireDaysOf(document),
      ...(env.fetch === undefined ? {} : { fetch: env.fetch }),
      ...(env.now === undefined ? {} : { now: env.now }),
    });
    return await fn(engine, file.store);
  } finally {
    await file.close();
  }
}
