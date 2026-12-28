// What the running service does when one of its receptionists is removed (PANT-2407). `cardea
// receptionist remove` runs in its own process and deletes the receptionist's files; the calls in
// progress are in this one. So the removal asks here first, through `receptionist.release`:
//
//   refuse  the receptionist takes no new call from now on; the calls in progress go on
//   finish  what is still in progress is ended with the receptionist's closing line, each call's
//           record is written, and everything this process has open of the receptionist is closed
//
// Both act only on a receptionist the registry says is being removed, which only an approved removal
// sets, and only on the channels and sessions that joined under its slug (D10).
import type { LocalTalk } from '../channels/local/service.js';
import type { HomePath } from '../home/resolve.js';
import type { Logger } from '../log/logger.js';
import type { LiveRemovalAccess } from '../operations/types.js';
import type { Slug } from '../store/slug.js';
import { openSystemStore } from '../store/system-store.js';
import { TakeoverError } from '../takeover/types.js';
import type { HomeRuntime } from './adapters.js';
import type { createLiveSide } from './live-side.js';

export interface LiveRemovalDeps {
  home: HomePath;
  live: ReturnType<typeof createLiveSide>;
  talk?: Pick<LocalTalk, 'drain'>;
  /** The open home, when anything opened it. */
  runtime(): HomeRuntime | undefined;
  log: Pick<Logger, 'warn'>;
  /** How long an ended call gets to say its closing line and write its record before it is cut. */
  graceMs?: number;
}

const POLL_MS = 25;
const DEFAULT_GRACE_MS = 10_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function createLiveRemoval(deps: LiveRemovalDeps): LiveRemovalAccess {
  const { home, live, log } = deps;
  /** Per receptionist: every session that was live at some point since its removal began. */
  const seen = new Map<string, Set<string>>();

  /** Why nothing of the receptionist is refused or ended here, or undefined when it is being removed. */
  const refusal = async (askedHome: HomePath, slug: Slug): Promise<string | undefined> => {
    if (askedHome !== home) return 'This service runs another instance home.';
    const registry = await openSystemStore(home);
    let state: string | undefined;
    try {
      state = (await registry.getReceptionist(slug))?.state;
    } finally {
      await registry.close();
    }
    return state === 'removing'
      ? undefined
      : `${slug} is not being removed; a receptionist is released only by cardea receptionist remove.`;
  };

  /** Refuses new calls and returns the sessions live now. */
  const refuse = async (slug: Slug): Promise<string[]> => {
    for (const channel of live.channels(slug)) channel.refuse();
    const ids = (await live.services.liveCalls(home, slug)).list().map((call) => call.sessionId);
    const known = seen.get(slug) ?? new Set<string>();
    for (const id of ids) known.add(id);
    seen.set(slug, known);
    return ids;
  };

  /** Sessions in the live list, or calls a channel still holds (one that is starting has no session yet). */
  const count = async (slug: Slug): Promise<number> => {
    const listed = (await refuse(slug)).length;
    const held = live.channels(slug).reduce((sum, channel) => sum + channel.activeCalls(), 0);
    return Math.max(listed, held);
  };

  return {
    async refuse(askedHome, slug, waitMs) {
      const reason = await refusal(askedHome, slug);
      if (reason !== undefined) return { ok: false, reason };
      const deadline = Date.now() + waitMs;
      let left = await count(slug);
      while (left > 0 && Date.now() < deadline) {
        await sleep(Math.min(POLL_MS, Math.max(1, deadline - Date.now())));
        left = await count(slug);
      }
      return { ok: true, live: left };
    },

    async finish(askedHome, slug, by) {
      const reason = await refusal(askedHome, slug);
      if (reason !== undefined) return { ok: false, reason };
      const warn = (error: unknown, message: string): void => log.warn({ err: error, receptionist: slug }, message);
      const open = await refuse(slug);
      // A phone call hears the closing line and is hung up, as when the operator ends it.
      const takeover = await live.services.takeover(home, slug);
      await Promise.all(
        open.map(async (sessionId) => {
          try {
            await takeover.end(sessionId, by);
          } catch (error) {
            // Not a call an operator can end (a typed test conversation), or it ended meanwhile.
            if (!(error instanceof TakeoverError)) warn(error, 'a call could not be ended for the removal');
          }
        }),
      );
      // Each call says its line, ends and writes its record; one that does not is cut.
      const channels = live.channels(slug);
      const deadline = Date.now() + (deps.graceMs ?? DEFAULT_GRACE_MS);
      while (channels.some((channel) => channel.activeCalls() > 0) && Date.now() < deadline) await sleep(POLL_MS);
      // Only then the typed test conversations, which have no closing line to say. Their runtime writes
      // through its own connection to the receptionist's file, and two connections that write at the
      // same moment in this one process lock each other out, so the calls' records go first.
      try {
        await deps.talk?.drain(home, slug, 0);
      } catch (error) {
        warn(error, 'the test conversations could not be ended for the removal');
      }
      await Promise.all(
        channels.map((channel) =>
          channel.stop().catch((error: unknown) => warn(error, 'a channel could not be stopped for the removal')),
        ),
      );
      try {
        await deps.runtime()?.release(slug);
      } catch (error) {
        warn(error, 'the receptionist could not be released for the removal');
      }
      const sessions = [...(seen.get(slug) ?? [])];
      seen.delete(slug);
      return { ok: true, sessions, ended: open.length };
    },
  };
}
