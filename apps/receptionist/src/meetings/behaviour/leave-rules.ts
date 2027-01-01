// When the receptionist leaves a meeting nobody sent it away from (j3-meeting-screening, meetings plan
// 4.9, D42): code and a clock, whatever is being said. Every limit is finite.
import type { LeaveReason } from '../../contracts/meeting.js';

const MINUTE = 60_000;
/** How long after the scheduled end it stays: meetings run over a little. */
export const OVERTIME_MS = 5 * MINUTE;
/** How long it stays where nothing at all is heard, or where it is alone. */
export const SILENT_MS = 5 * MINUTE;
/** How long it stays once everybody who was there has gone (recorders do not count as people). */
export const DESERTED_MS = 30_000;
export const DEFAULT_MAX_MINUTES = 60;
/**
 * How long it stays by phone where nothing is heard and nobody knows when the meeting is over. Shorter than the time
 * between two announcements (`REPEAT_EVERY_MS`): its own lines count as sound, and it would never leave.
 */
export const UNCOUNTED_SILENT_MS = 12 * MINUTE;
/** How long it stays by phone after its line dropped and it called again, while nobody is heard: the host may have ended it. */
export const UNHEARD_AGAIN_MS = 3 * MINUTE;

export interface StayFacts {
  /** When it was let in. */
  joinedAt: number;
  /** `meetings.max_minutes`. */
  maxMinutes: number;
  /** When the meeting is over by its invitation. */
  scheduledEnd?: number;
  /** When somebody was last heard, or it was let in; absent while it waits for the operator. */
  quietSince?: number;
  /** Since when the joiner says that nobody else is there. */
  aloneSince?: number;
  /** Somebody was there before: it is not waiting for the first person. */
  hadCompany?: boolean;
  /**
   * It only takes notes and is known to have had company here (PANT-4249): a quiet meeting, or one that runs
   * over, is still their meeting. Only its longest stay, and everybody having gone, end it.
   */
  notesToTheEnd?: boolean;
  /**
   * The way in cannot count people (a phone call, PANT-4256): silence says nothing about who is there. Before the
   * planned end it is no reason to leave; after it, it stays while somebody was heard in the last minutes.
   */
  uncounted?: boolean;
  /** By phone: when it came back after its line dropped, while nobody was heard since. */
  unheardSince?: number;
  /**
   * It hosts the meeting and no person has come yet (PANT-4933): a recorder or note-taker is nobody. It waits for
   * the guest until `guestWaitUntil`, else until the booked end, else its longest stay, and then leaves because
   * the guest did not come. Silence and being alone count only from the first person.
   */
  waitsForGuest?: boolean;
  /** When it stops waiting for the guest: `meetings.guest_wait_minutes` after it was let in. */
  guestWaitUntil?: number;
}

/** Why it must leave at `now`, or undefined while it may stay. */
export function leaveRule(facts: StayFacts, now: number): LeaveReason | undefined {
  if (facts.uncounted === true) {
    if (now >= facts.joinedAt + facts.maxMinutes * MINUTE) return 'max_minutes';
    if (facts.quietSince === undefined) return undefined;
    // A host who ends the meeting looks like a line that dropped: what it called again may be an empty room.
    if (facts.unheardSince !== undefined && now >= facts.unheardSince + UNHEARD_AGAIN_MS) return 'silent';
    if (facts.scheduledEnd === undefined) return now >= facts.quietSince + UNCOUNTED_SILENT_MS ? 'silent' : undefined;
    return now >= facts.scheduledEnd && now >= facts.quietSince + SILENT_MS ? 'scheduled_end' : undefined;
  }
  if (facts.waitsForGuest === true) {
    const until = facts.guestWaitUntil ?? facts.scheduledEnd;
    if (until !== undefined && now >= until) return 'no_show';
    return now >= facts.joinedAt + facts.maxMinutes * MINUTE ? 'no_show' : undefined;
  }
  if (facts.notesToTheEnd !== true && facts.scheduledEnd !== undefined && now >= facts.scheduledEnd + OVERTIME_MS)
    return 'scheduled_end';
  if (now >= facts.joinedAt + facts.maxMinutes * MINUTE) return 'max_minutes';
  if (facts.hadCompany === true && facts.aloneSince !== undefined && now >= facts.aloneSince + DESERTED_MS) {
    return 'silent';
  }
  if (facts.notesToTheEnd === true) return undefined;
  const since = [facts.quietSince, facts.aloneSince].filter((at) => at !== undefined);
  return since.some((at) => now >= at + SILENT_MS) ? 'silent' : undefined;
}
