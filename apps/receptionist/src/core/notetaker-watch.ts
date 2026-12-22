// The notetaker adapter's signal (PANT-2763): where a notes source says whether its bot is in a
// meeting, each meeting on now with no signal yet is asked about once a round. A bot removed, kept out
// or never invited is a signal, which offers local capture once (meetings-fallback.ts). A source with
// no `presence` (Circleback today) is not asked; a removal then comes from the operator.
import type { NotesSource } from '../contracts/notes-source.js';
import type { HomePath } from '../home/resolve.js';
import { createMeetingFallbackStore } from '../meetings/fallback/store.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { MeetingFallbackServices } from './meetings-fallback.js';

const ROUND_MS = 60_000;

export interface NotetakerWatchDeps {
  home: HomePath;
  slugs: Slug[];
  /** The receptionist's notes source, opened for one round; undefined when it has none. */
  source(slug: Slug): Promise<{ source: NotesSource; close(): Promise<void> } | undefined>;
  fallback: MeetingFallbackServices;
  now?: () => number;
  roundMs?: number;
}

/** One round over every receptionist. Errors are dropped: the next round asks again. Never logs. */
export async function watchNotetakersOnce(deps: NotetakerWatchDeps, signal: AbortSignal): Promise<void> {
  const now = deps.now ?? Date.now;
  for (const slug of deps.slugs) {
    if (signal.aborted) return;
    try {
      const at = new Date(now()).toISOString();
      // The source is opened only when a meeting is on with no signal yet.
      const meetings = await readReceptionistFile(deps.home, slug, (db) =>
        createMeetingFallbackStore(db, now).unsignalled(at),
      );
      if (meetings.length === 0) continue;
      const opened = await deps.source(slug);
      if (opened === undefined) continue;
      try {
        const presence = opened.source.presence?.bind(opened.source);
        if (presence === undefined) continue;
        for (const meeting of meetings) {
          if (signal.aborted) return;
          const said = await presence(
            { startsAt: Date.parse(meeting.startsAt), endsAt: Date.parse(meeting.endsAt) },
            signal,
          ).catch(() => 'unknown' as const);
          await deps.fallback.notetaker(deps.home, slug, meeting.id, said);
        }
      } finally {
        await opened.close();
      }
    } catch {
      // A file or a provider not available now is asked again next round.
    }
  }
}

// A slow round never overlaps the next one.
export function startNotetakerWatch(deps: NotetakerWatchDeps) {
  const controller = new AbortController();
  let timer: NodeJS.Timeout;
  let running: Promise<void>;
  const tick = async () => {
    await watchNotetakersOnce(deps, controller.signal);
    if (!controller.signal.aborted) {
      timer = setTimeout(() => {
        running = tick();
      }, deps.roundMs ?? ROUND_MS);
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
