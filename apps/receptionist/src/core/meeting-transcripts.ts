// Looks for the transcripts of meetings that are over, in the running service (PANT-4312, s45-after): one round over
// every receptionist, again and again. What is due, and when, is in the receptionist's own file, so a round after a
// restart goes on where the last one stopped.
import type { MeetingTranscripts } from '../contracts/meeting-transcript.js';
import { transcriptChoices } from '../meetings/joiners.js';
import { lookForTranscripts, type OpenedTranscripts } from '../meetings/transcripts/look.js';
import { anythingDue } from '../meetings/transcripts/store.js';
import { readSettings } from '../settings/service.js';
import { openReceptionistFile, readReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import type { AdapterMechanism } from './main.js';

const ROUND_MS = 30_000;

export interface TranscriptWatchDeps {
  mechanism: Pick<AdapterMechanism, 'open' | 'registry' | 'joinerKinds'>;
  home: HomePath;
  slugs: Slug[];
  now?: () => number;
  roundMs?: number;
}

/** One round. Errors are dropped: a file or an adapter that is not available now is asked again. Never logs. */
export async function watchTranscriptsOnce(deps: TranscriptWatchDeps, signal: AbortSignal): Promise<void> {
  const now = deps.now ?? Date.now;
  for (const slug of deps.slugs) {
    if (signal.aborted) return;
    try {
      const at = new Date(now()).toISOString();
      if (!(await readReceptionistFile(deps.home, slug, (db) => anythingDue(db, at)))) continue;
      const file = await openReceptionistFile(deps.home, slug);
      try {
        await lookForTranscripts(file.store, {
          now,
          signal,
          async open(meeting) {
            const { document } = await readSettings(file.store);
            const runtime = deps.mechanism.open(deps.home);
            const opened: OpenedTranscripts[] = [];
            const close = async () => {
              for (const { transcripts } of opened) await Promise.resolve(transcripts.dispose?.()).catch(() => {});
              await runtime.close();
            };
            for (const { id, settings } of transcriptChoices(document, deps.mechanism.joinerKinds, meeting.platform)) {
              const adapter = deps.mechanism.registry.get(id);
              if (adapter === undefined) continue;
              try {
                const scope = await runtime.access.scopeFor(slug, adapter);
                const transcripts = await adapter.create(scope, adapter.settingsSchema.parse(settings));
                opened.push({ id, transcripts: transcripts as MeetingTranscripts });
              } catch {
                // Not signed in, or a key is missing: asked again at its next turn.
              }
            }
            return { opened, close };
          },
        });
      } finally {
        await file.close();
      }
    } catch {
      // The next round asks again.
    }
  }
}

// A slow round never overlaps the next one.
export function startTranscriptWatch(deps: TranscriptWatchDeps) {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void>;
  const tick = async () => {
    await watchTranscriptsOnce(deps, controller.signal);
    if (!controller.signal.aborted) {
      timer = setTimeout(() => {
        running = tick();
      }, deps.roundMs ?? ROUND_MS);
      timer.unref();
    }
  };
  running = tick();
  return {
    async stop() {
      controller.abort();
      clearTimeout(timer);
      await running;
    },
  };
}
