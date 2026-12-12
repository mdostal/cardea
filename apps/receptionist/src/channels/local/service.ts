// The talk sessions the operator service holds (ui-talk-page): one local
// channel per receptionist, each on that receptionist's own host, so a
// session id only ever reaches the receptionist that started it (D10). The
// composition root supplies `receptionist`, which builds the host with the
// event decorators, as it does for every channel.
import type { CallOutcome, ConversationHost } from '../../contracts/index.js';
import type { HomePath } from '../../home/resolve.js';
import type { TalkOutcome, TalkSessions } from '../../operations/types.js';
import type { Slug } from '../../store/slug.js';
import type { ConsoleTimers } from '../console/session.js';
import { createLocalChannel, type LocalChannel, LocalTalkError } from './adapter.js';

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
}

export interface LocalTalkOptions {
  /** Opens a receptionist for talking; throws a `LocalTalkError` naming the fix when it cannot. */
  receptionist(home: HomePath, slug: Slug): Promise<LocalReceptionist>;
  timers: ConsoleTimers;
  maxSessions?: number;
}

export interface LocalTalk extends TalkSessions {
  /** Hangs up every session. */
  dispose(): Promise<void>;
}

interface Opened {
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

  const open = (home: HomePath, slug: Slug): Promise<Opened> => {
    const key = `${home}\u0000${slug}`;
    let entry = opened.get(key);
    if (!entry) {
      entry = opts.receptionist(home, slug).then((receptionist) => ({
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
    async start(home, { slug, callerLabel }) {
      try {
        const found = await open(home, slug);
        const started = await found.channel.start(found.receptionist.host, callerLabel);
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
    async voiceConfigured(home, slug) {
      try {
        return (await open(home, slug)).receptionist.voiceConfigured;
      } catch {
        return false;
      }
    },
    async dispose() {
      const all = await Promise.allSettled(opened.values());
      await Promise.all(all.flatMap((r) => (r.status === 'fulfilled' ? [r.value.channel.dispose()] : [])));
    },
  };
}
