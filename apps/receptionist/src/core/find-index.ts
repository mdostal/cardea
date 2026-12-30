// Keeps "find what was said" up to date while the service runs (PANT-4255): the words of every finished conversation,
// and after an upgrade those of all earlier ones, are put in the index in short steps with rests between them, and
// what was deleted is cleaned out of its pages. The start does not wait for it, and it stands still while anybody is in
// a conversation: a step is short, but a busy disk can hold it, and everything in this process, for seconds. What a
// run did not finish, the next one goes on with.
import { catchUpIndex, hasIndexWork } from '../calls/find-index.js';
import type { Logger } from '../log/logger.js';
import { openReceptionistFile, readReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';

/** How often it looks for a conversation that ended. */
const EVERY_MS = 10_000;

export function startFindIndex(opts: {
  home: HomePath;
  receptionists(): Promise<readonly { slug: string; state: string }[]>;
  /** Whether this receptionist is in a conversation now, on any channel. */
  live(slug: Slug): Promise<boolean>;
  log: Pick<Logger, 'warn'>;
  everyMs?: number;
}): { stop(): Promise<void> } {
  const ending = new AbortController();
  const { signal } = ending;
  let timer: NodeJS.Timeout;
  /** Said once for each receptionist, not every ten seconds. */
  const warned = new Set<string>();

  const round = async (): Promise<void> => {
    const all = await opts.receptionists();
    const busy = async (): Promise<boolean> => {
      for (const { slug } of all) if (await opts.live(slug as Slug)) return true;
      return false;
    };
    for (const { slug, state } of all) {
      if (signal.aborted || (await busy())) return;
      if (state !== 'ready') continue;
      try {
        if (!(await readReceptionistFile(opts.home, slug as Slug, hasIndexWork))) continue;
        const file = await openReceptionistFile(opts.home, slug as Slug);
        try {
          await catchUpIndex(file.store, { signal, busy });
        } finally {
          await file.close();
        }
        warned.delete(slug);
      } catch (error) {
        if (!warned.has(slug))
          opts.log.warn({ err: error, receptionist: slug }, 'conversations could not be made findable yet');
        warned.add(slug);
      }
    }
  };
  let running: Promise<void> = Promise.resolve();
  const next = (ms: number): void => {
    timer = setTimeout(() => {
      running = round()
        .catch(() => undefined)
        .then(() => {
          if (!signal.aborted) next(opts.everyMs ?? EVERY_MS);
        });
    }, ms);
    timer.unref();
  };
  next(0);
  return {
    async stop() {
      ending.abort();
      clearTimeout(timer);
      await running;
    },
  };
}
