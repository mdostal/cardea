// When an automatic update may restart Cardea (PANT-3318): never during a conversation, and never
// inside the window before a scheduled meeting (`update.meeting_window_minutes`, default 60) or while
// one is being joined or held. Nor within a few minutes of a call's end (PANT-3755): a caller who was cut
// off or forgot something calls straight back, and a restart takes the phone line down for a while.
import type { HomePath } from '../home/resolve.js';
import { openReceptionistStore } from '../store/receptionist-store.js';
import { openSystemStore } from '../store/system-store.js';

export interface QuietFacts {
  /** Live calls across every receptionist. */
  liveCalls: number;
  /** Meetings being joined or held now. */
  meetingsInProgress: number;
  /** The earliest start of a held or scheduled meeting, ISO 8601, if any. */
  nextMeetingAt?: string;
  /** Receptionists whose database could not be opened: whether they hold a meeting is not known. */
  unreadable?: string[];
  /** When the last recorded call of any receptionist ended, ISO 8601, if any. */
  lastCallAt?: string;
}

/** How long after a call's end an automatic update waits before it restarts Cardea. */
export const RECENT_CALL_MINUTES = 5;

/** A warning goes with quiet when a person goes on although something could not be read. */
export type Quiet = { quiet: true; warning?: string } | { quiet: false; reason: string };

/**
 * Whether a restart now would interrupt nothing. A receptionist whose database cannot be opened might
 * hold a meeting: the timer waits, while a person at the terminal (`acceptUnreadable`) goes on after a
 * warning, so the release that fixes that database can still be installed.
 */
export function judgeQuiet(
  facts: QuietFacts,
  opts: { now: number; windowMinutes: number; acceptUnreadable?: boolean; recentCallMinutes?: number },
): Quiet {
  if (facts.liveCalls > 0) {
    return { quiet: false, reason: `${facts.liveCalls} call${facts.liveCalls === 1 ? ' is' : 's are'} live` };
  }
  const recent = opts.recentCallMinutes ?? 0;
  if (recent > 0 && facts.lastCallAt !== undefined) {
    const ended = Date.parse(facts.lastCallAt);
    if (!Number.isNaN(ended) && opts.now - ended < recent * 60_000) {
      return {
        quiet: false,
        reason: `a call ended at ${facts.lastCallAt}, less than ${recent} minutes ago, and the caller may call back`,
      };
    }
  }
  if (facts.meetingsInProgress > 0) return { quiet: false, reason: 'a meeting is being joined or held' };
  if (facts.nextMeetingAt !== undefined) {
    const starts = Date.parse(facts.nextMeetingAt);
    if (!Number.isNaN(starts) && starts - opts.now <= opts.windowMinutes * 60_000) {
      return {
        quiet: false,
        reason: `a meeting starts at ${facts.nextMeetingAt}, within the ${opts.windowMinutes}-minute window`,
      };
    }
  }
  const unreadable = facts.unreadable ?? [];
  if (unreadable.length > 0) {
    const what = `the database of ${unreadable.join(', ')} could not be opened, so a meeting there is not ruled out`;
    return opts.acceptUnreadable === true ? { quiet: true, warning: what } : { quiet: false, reason: what };
  }
  return { quiet: true };
}

/**
 * The meetings of every receptionist of `home`: those in progress, and the earliest held or scheduled
 * one that has not ended; and when its last recorded call ended. A receptionist whose file cannot be
 * opened is named in `unreadable`.
 */
export async function meetingFacts(
  home: HomePath,
  now: number,
): Promise<{ meetingsInProgress: number; nextMeetingAt?: string; unreadable?: string[]; lastCallAt?: string }> {
  const registry = await openSystemStore(home);
  let inProgress = 0;
  let next: string | undefined;
  let lastCall: number | undefined;
  const unreadable: string[] = [];
  try {
    for (const row of await registry.listReceptionists()) {
      let store: Awaited<ReturnType<typeof openReceptionistStore>>;
      try {
        store = await openReceptionistStore(home, row.slug, registry);
      } catch {
        unreadable.push(row.slug);
        continue;
      }
      try {
        const busy = await store.get<{ n: number }>(
          "select count(*) as n from meetings where state in ('joining', 'in_meeting')",
        );
        inProgress += busy?.n ?? 0;
        const coming = await store.get<{ starts_at: string }>(
          "select starts_at from meetings where state in ('held', 'scheduled') and ends_at > ? order by starts_at limit 1",
          [new Date(now).toISOString()],
        );
        if (coming !== undefined && (next === undefined || coming.starts_at < next)) next = coming.starts_at;
        const call = await store.get<{ ended_at: string | null }>('select max(ended_at) as ended_at from calls');
        const ended = call?.ended_at ? Date.parse(call.ended_at) : Number.NaN;
        if (!Number.isNaN(ended) && (lastCall === undefined || ended > lastCall)) lastCall = ended;
      } finally {
        await store.close();
      }
    }
  } finally {
    await registry.close();
  }
  return {
    meetingsInProgress: inProgress,
    ...(next === undefined ? {} : { nextMeetingAt: next }),
    ...(unreadable.length === 0 ? {} : { unreadable }),
    ...(lastCall === undefined ? {} : { lastCallAt: new Date(lastCall).toISOString() }),
  };
}
