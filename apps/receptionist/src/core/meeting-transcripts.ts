// Looks for the transcripts of meetings that are over, in the running service (PANT-4312, s45-after): one round over
// every receptionist, again and again. What is due, and when, is in the receptionist's own file, so a round after a
// restart goes on where the last one stopped.
import type { MeetingPlatform } from '../contracts/meeting.js';
import type { MeetingTranscripts } from '../contracts/meeting-transcript.js';
import { transcriptChoices } from '../meetings/joiners.js';
import { lookForTranscripts, type OpenedTranscripts } from '../meetings/transcripts/look.js';
import { anythingDue } from '../meetings/transcripts/store.js';
import type { SettingsDocument } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { openReceptionistFile, readReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import type { HomeRuntime } from './adapters.js';
import type { AdapterMechanism } from './main.js';

const ROUND_MS = 30_000;

export interface TranscriptWatchDeps {
  mechanism: Pick<AdapterMechanism, 'open' | 'registry' | 'joinerKinds'>;
  home: HomePath;
  slugs: Slug[];
  now?: () => number;
  roundMs?: number;
}

/** The adapters for the service of a meeting, in order, each opened; the caller closes them. */
export async function openTranscripts(
  deps: Pick<TranscriptWatchDeps['mechanism'], 'registry' | 'joinerKinds'> & { runtime: HomeRuntime; slug: Slug },
  document: SettingsDocument,
  platform: MeetingPlatform,
): Promise<{ opened: OpenedTranscripts[]; close(): Promise<void> }> {
  const opened: OpenedTranscripts[] = [];
  const close = async () => {
    for (const { transcripts } of opened) await Promise.resolve(transcripts.dispose?.()).catch(() => {});
    await deps.runtime.close();
  };
  for (const { id, settings } of transcriptChoices(document, deps.joinerKinds, platform)) {
    const adapter = deps.registry.get(id);
    if (adapter === undefined) continue;
    try {
      const scope = await deps.runtime.access.scopeFor(deps.slug, adapter);
      const transcripts = await adapter.create(scope, adapter.settingsSchema.parse(settings));
      opened.push({ id, transcripts: transcripts as MeetingTranscripts });
    } catch {
      // Not signed in, or a key is missing: asked again at its next turn.
    }
  }
  return { opened, close };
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
            return openTranscripts({ ...deps.mechanism, runtime, slug }, document, meeting.platform);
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
