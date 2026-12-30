// Brings call recordings that are still at the carrier to this computer (PANT-3736): one whose call ended while Cardea
// was stopping, whose file was not ready in the first minutes, or whose copy at the carrier could not be deleted.
import type { Registry } from '@cardea/conversation';
import type { HomePath } from '../home/resolve.js';
import type { Logger } from '../log/logger.js';
import { storedPlivoRecorder } from '../phone/recorders.js';
import { LocalRecordings } from '../recording/local-recordings.js';
import { containedReceptionistDir, type Slug } from '../store/slug.js';
import type { HomeRuntime } from './adapters.js';

const EVERY_MS = 10 * 60_000;

export interface RecordingsSchedule {
  /** Resolves when the round in progress, if any, has ended; none starts afterwards. */
  stop(): Promise<void>;
}

/** One round over the receptionists that have a recording to bring here. One that fails leaves the others. */
export async function collectRecordings(opts: {
  home: HomePath;
  slugs: readonly string[];
  open(home: HomePath): HomeRuntime;
  registry: Registry;
  log: Pick<Logger, 'warn'>;
}): Promise<void> {
  for (const slug of opts.slugs) {
    const dir = containedReceptionistDir(opts.home, slug as Slug, { mustExist: true });
    const waiting = dir.ok ? new LocalRecordings(dir.dir).allPending() : [];
    if (waiting.length === 0) continue;
    const runtime = opts.open(opts.home);
    try {
      const recorder = storedPlivoRecorder({ ...opts, slug: slug as Slug, runtime });
      for (const { recordingId } of waiting) {
        await recorder.collect(recordingId).catch((error: unknown) => {
          opts.log.warn({ err: error, receptionist: slug }, 'a call recording could not be brought here yet');
        });
      }
    } finally {
      await runtime.close();
    }
  }
}

export function startRecordingsCollection(opts: {
  round(): Promise<void>;
  log: Pick<Logger, 'warn'>;
  everyMs?: number;
}): RecordingsSchedule {
  let stopped = false;
  let running: Promise<void> = Promise.resolve();
  const next = (): void => {
    running = running
      .then(() => (stopped ? undefined : opts.round()))
      .catch((error: unknown) => {
        opts.log.warn({ err: error }, 'call recordings could not be looked for; it is tried again');
      });
  };
  const first = setTimeout(next, 0);
  const timer = setInterval(next, opts.everyMs ?? EVERY_MS);
  first.unref();
  timer.unref();
  return {
    async stop() {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
      await running;
    },
  };
}

/** The recordings a receptionist keeps on this computer. */
export function localRecordingsOf(home: HomePath, slug: Slug): LocalRecordings {
  const dir = containedReceptionistDir(home, slug, { mustExist: true });
  if (!dir.ok) throw new Error(dir.reason);
  return new LocalRecordings(dir.dir);
}
