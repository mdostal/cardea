// The talk sessions the operator service holds (ui-talk-page): one local
// channel per receptionist, each on that receptionist's own host, so a
// session id only ever reaches the receptionist that started it (D10). The
// composition root supplies `receptionist`, which builds the host with the
// event decorators, as it does for every channel.
import type { CallOutcome, ConversationHost } from '../../contracts/index.js';
import type { HomePath } from '../../home/resolve.js';
import type { Slug } from '../../store/slug.js';
import type { ConsoleTimers } from '../console/session.js';
import { createLocalChannel, type LocalChannel, LocalTalkError } from './adapter.js';
import type { TalkOutcome, TalkSessions } from './types.js';

/** What the talk sessions need of one receptionist. */
export interface LocalReceptionist {
  /** The receptionist's host, decorated with the event decorators. */
  host: ConversationHost;
  /** The receptionist's contact-id salt. */
  salt: string;
  /** A forward target's label from the receptionist's settings. */
  labelOf(targetId: string): string | undefined;
  /** Whether local voice is set up for it. */
  voiceConfigured: boolean;
  /** True once the receptionist these belong to is gone, so the next start opens it again. */
  stale?(): Promise<boolean>;
  /** Releases what was opened for it, once its sessions ended. */
  close?(): Promise<void>;
}

export interface LocalTalkOptions {
  /** Opens a receptionist for talking; throws a `LocalTalkError` naming the fix when it cannot. */
  receptionist(home: HomePath, slug: Slug): Promise<LocalReceptionist>;
  timers: ConsoleTimers;
  maxSessions?: number;
}

export interface LocalTalk extends TalkSessions {
  /** Refuses any new sessions for `slug` with the standard unavailable response. */
  markRemoving(home: HomePath, slug: Slug): void;
  /** Waits for live sessions of `slug` to end up to `timeoutMs` (0 ends them immediately), then disposes its channel. */
  drain(home: HomePath, slug: Slug, timeoutMs: number): Promise<void>;
  /** Hangs up every session. */
  dispose(): Promise<void>;
}

interface Opened {
  slug: Slug;
  receptionist: LocalReceptionist;
  channel: LocalChannel;
}

function failure(error: unknown): { ok: false; reason: string } {
  if (error instanceof LocalTalkError) return { ok: false, reason: error.message };
  throw error;
}

export function createLocalTalk(opts: LocalTalkOptions): LocalTalk {
  const opened = new Map<string, Promise<Opened>>();
  const bySession = new Map<string, Opened>();
  const removing = new Set<string>();

  const keyFor = (home: HomePath, slug: Slug): string => `${home}\u0000${slug}`;

  const open = (home: HomePath, slug: Slug): Promise<Opened> => {
    const key = keyFor(home, slug);
    let entry = opened.get(key);
    if (!entry) {
      entry = opts.receptionist(home, slug).then((receptionist) => ({
        slug,
        receptionist,
        channel: createLocalChannel({
          salt: receptionist.salt,
          timers: opts.timers,
          ...(opts.maxSessions === undefined ? {} : { maxSessions: opts.maxSessions }),
        }),
      }));
      entry.catch(() => opened.delete(key));
      opened.set(key, entry);
    }
    return entry;
  };

  /** Ends what is open and releases the receptionist. */
  const shut = async (entry: Opened): Promise<void> => {
    await entry.channel.dispose();
    await entry.receptionist.close?.();
  };

  /** The open receptionist, opened again when the one held was removed. */
  const current = async (home: HomePath, slug: Slug): Promise<Opened> => {
    const found = await open(home, slug);
    if (!(await found.receptionist.stale?.())) return found;
    const key = keyFor(home, slug);
    // Only the first of two starts that see it stale replaces it.
    if ((await opened.get(key)) === found) {
      opened.delete(key);
      await shut(found);
    }
    return open(home, slug);
  };

  const owner = (sessionId: string): Opened => {
    const found = bySession.get(sessionId);
    // The channel keeps a few ended sessions' outcomes; one it has let go of is gone here too.
    if (found && !found.channel.has(sessionId)) bySession.delete(sessionId);
    if (!found?.channel.has(sessionId))
      throw new LocalTalkError('no open talk session with that id; start one with talk.start');
    return found;
  };

  const ended = (found: Opened, outcome: CallOutcome): TalkOutcome => {
    if (outcome.kind !== 'forwarded') return { outcome };
    const label = found.receptionist.labelOf(outcome.targetId);
    return label === undefined ? { outcome } : { outcome, targetLabel: label };
  };

  return {
    async start(home, { slug, callerLabel, interview, trying }) {
      if (removing.has(keyFor(home, slug))) {
        return { ok: false, reason: `Receptionist ${slug} is unavailable (removing).` };
      }
      try {
        const found = await current(home, slug);
        const started = await found.channel.start(found.receptionist.host, callerLabel, interview, trying);
        bySession.set(started.sessionId, found);
        return { ok: true, ...started };
      } catch (error) {
        return failure(error);
      }
    },
    async say(_home, { sessionId, text }) {
      try {
        const found = owner(sessionId);
        const turn = await found.channel.say(sessionId, text);
        return turn.outcome
          ? { ok: true, replies: turn.replies, ended: ended(found, turn.outcome) }
          : { ok: true, replies: turn.replies };
      } catch (error) {
        return failure(error);
      }
    },
    async end(_home, { sessionId }) {
      try {
        const found = owner(sessionId);
        return { ok: true, ...ended(found, await found.channel.end(sessionId)) };
      } catch (error) {
        return failure(error);
      }
    },
    slugOf: (sessionId) => bySession.get(sessionId)?.slug,
    async voiceConfigured(home, slug) {
      try {
        return (await open(home, slug)).receptionist.voiceConfigured;
      } catch {
        return false;
      }
    },
    markRemoving(home, slug) {
      removing.add(keyFor(home, slug));
    },
    async drain(home, slug, timeoutMs) {
      const key = keyFor(home, slug);
      removing.add(key);
      try {
        await drainOpened(key, timeoutMs);
      } finally {
        // The registry refuses a removed slug from here on; one added again under the same slug starts clean.
        removing.delete(key);
      }
    },
    async dispose() {
      const all = await Promise.allSettled(opened.values());
      await Promise.all(all.flatMap((r) => (r.status === 'fulfilled' ? [shut(r.value)] : [])));
    },
  };

  async function drainOpened(key: string, timeoutMs: number): Promise<void> {
    const entry = opened.get(key);
    if (!entry) return;
    let found: Opened;
    try {
      found = await entry;
    } catch {
      opened.delete(key);
      return;
    }
    const activeIds = () => {
      const ids: string[] = [];
      for (const [sid, ownerEntry] of bySession.entries()) {
        if (ownerEntry === found && found.channel.has(sid)) ids.push(sid);
      }
      return ids;
    };
    if (timeoutMs > 0) {
      const deadline = Date.now() + timeoutMs;
      // The channel still knows a session that ended a moment ago, so the open ones are counted.
      while (found.channel.open() > 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, Math.min(25, Math.max(1, deadline - Date.now()))));
      }
    }
    for (const sid of activeIds()) {
      try {
        await found.channel.end(sid);
      } catch {
        // Session already ended.
      }
      bySession.delete(sid);
    }
    await shut(found);
    opened.delete(key);
  }
}
