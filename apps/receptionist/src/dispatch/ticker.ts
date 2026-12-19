// Works the dispatches of every receptionist in the running service once a minute (PANT-2939): holds the
// drafts and follow-ups that are waiting, notes which drafts were sent or dropped, and delivers outcomes
// to a webhook. It sends nothing itself: a draft leaves only when that one item is approved.
import type { Logger } from '../log/logger.js';

export interface DispatchTicker {
  stop(): Promise<void>;
}

const MINUTE_MS = 60_000;

export function startDispatchTicker(opts: {
  receptionists(): readonly string[];
  work(slug: string): Promise<void>;
  log: Logger;
  everyMs?: number;
}): DispatchTicker {
  let stopped = false;
  let running: Promise<void> = Promise.resolve();
  const sweep = async (): Promise<void> => {
    for (const slug of opts.receptionists()) {
      if (stopped) return;
      try {
        await opts.work(slug);
      } catch (error) {
        opts.log.warn({ err: error, receptionist: slug }, 'the dispatch work failed; it runs again in a minute');
      }
    }
  };
  const next = (): void => {
    running = running.then(sweep).catch(() => undefined);
  };
  const timer = setInterval(next, opts.everyMs ?? MINUTE_MS);
  timer.unref();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}
