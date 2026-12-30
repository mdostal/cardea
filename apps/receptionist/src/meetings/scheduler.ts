// What becomes of a stored meeting when its time comes (j3-invite-auto-join, meetings plan 4.7). The
// store is the one source of what is joined: each look takes the rows that are due and settles each in
// one transaction, so two looks, or two processes, never join one meeting twice.
//
// The limits that no setting can widen are asked again at the door, because an invitation may have been
// decided days ago and the calendar may not have answered since.
import { limitOf } from './policy.js';
import type { JoinRules } from './rules.js';
import type { PublishMeeting } from './state-events.js';
import type { DecideStart, MeetingStore, MeetingTarget, StoredMeeting } from './store.js';

/** A calendar read is asked for this long before a join, so that a late move or cancellation counts. */
export const FRESH_READ_MS = 60_000;

/** The readiness of a receptionist is looked at this long before a join, so its operator can still do something. */
export const READY_CHECK_MS = 10 * 60_000;

export interface MeetingSchedulerDeps {
  store: Pick<MeetingStore, 'due' | 'settle' | 'target'>;
  rules(): Promise<JoinRules>;
  publish: PublishMeeting;
  /**
   * Looks at whether the receptionist is ready for this meeting, and tells the operator what is missing
   * before it resolves (PANT-3284). `hold` keeps it out until the operator decides. It never throws.
   */
  ready?(meeting: StoredMeeting, joinsAt: number): Promise<'join' | 'hold'>;
  /** Walks into a meeting this scheduler moved to `joining`. It is not waited for, and it never throws. */
  join(meeting: StoredMeeting, target: MeetingTarget): void;
  /** Its time has come and the receptionist has no place left: it is asked again at the next look. */
  waits?(meeting: StoredMeeting): void;
  now(): number;
}

export interface MeetingScheduler {
  /** Settles everything that is due now. */
  look(): Promise<void>;
  /** When the calendar must have been read again for the joins that are near; undefined when none is. */
  freshSince(): Promise<number | undefined>;
}

const joinsAt = (meeting: StoredMeeting, { settings }: JoinRules): number =>
  Date.parse(meeting.startsAt) - settings.join_before_seconds * 1000;

/** How many meetings it may be in for this one to begin: the operator's own never share the one browser (PANT-4248). */
const placesFor = ({ reason }: StoredMeeting, { settings, linkSeats }: JoinRules): number =>
  reason === 'your_meeting'
    ? Math.min(settings.max_concurrent_meetings, linkSeats ?? Number.POSITIVE_INFINITY)
    : settings.max_concurrent_meetings;

/** What happens to one meeting now, or undefined when it has to wait. */
export function atItsStart(rules: JoinRules, now: number, ready: 'join' | 'hold' = 'join'): DecideStart {
  return ({ meeting, target, joined, occupied, activeCount }) => {
    const startsAt = Date.parse(meeting.startsAt);
    // Nobody approved it in time. It keeps the reason it was held for.
    if (meeting.state === 'held') {
      if (now < startsAt) return undefined;
      return { to: 'missed', ...(meeting.reason === null ? {} : { reason: meeting.reason }) };
    }
    if (meeting.state !== 'scheduled') return undefined;
    const limit = limitOf(
      {
        startsAt,
        endsAt: Date.parse(meeting.endsAt),
        wayIn: rules.wayIn({ platform: meeting.platform, ...target }),
        cancelled: false,
      },
      {
        // A look comes every few seconds, so a window of nothing would miss every meeting.
        late_join_minutes: Math.max(1, rules.settings.late_join_minutes),
        max_joins_per_day: rules.settings.max_joins_per_day,
        max_concurrent_meetings: rules.settings.max_concurrent_meetings,
      },
      { joins: joined, taken: [] },
      now,
    );
    if (limit === 'too_late') return { to: 'missed', reason: limit };
    // One joined by hand is walked into by whoever asked for it.
    if (meeting.origin === 'operator') return undefined;
    // An approval by the operator is their answer to what is missing.
    if (ready === 'hold' && meeting.reason !== 'operator') return { to: 'held', reason: 'not_ready' };
    if (now < joinsAt(meeting, rules)) return undefined;
    if (limit !== undefined) return { to: limit === 'daily_cap' ? 'held' : 'skipped', reason: limit };
    // Respect per-receptionist concurrent meeting cap; wait for a slot while still within late_join_minutes.
    const active = activeCount ?? (occupied ? 1 : 0);
    return active >= placesFor(meeting, rules) ? undefined : { to: 'joining' };
  };
}

export function createMeetingScheduler(deps: MeetingSchedulerDeps): MeetingScheduler {
  const { store, now } = deps;
  const dueBy = async (more: number): Promise<{ rules: JoinRules; due: StoredMeeting[] }> => {
    const rules = await deps.rules();
    const until = now() + rules.settings.join_before_seconds * 1000 + more;
    return { rules, due: await store.due(new Date(until).toISOString()) };
  };

  return {
    async look() {
      const { rules, due } = await dueBy(deps.ready === undefined ? 0 : READY_CHECK_MS);
      for (const meeting of due) {
        const { id } = meeting;
        const waits = meeting.state === 'scheduled' && meeting.origin === 'invitation';
        const ready = waits ? await deps.ready?.(meeting, joinsAt(meeting, rules)) : undefined;
        let target: MeetingTarget | undefined;
        const moved = await store.settle(id, (facts) => {
          target = facts.target;
          return atItsStart(rules, now(), ready)(facts);
        });
        if (moved === undefined) {
          if (waits && ready !== 'hold' && now() >= joinsAt(meeting, rules)) deps.waits?.(meeting);
          continue;
        }
        if (moved.state === 'joining') deps.join(moved, target ?? {});
        else deps.publish(moved);
      }
    },

    async freshSince() {
      const { rules, due } = await dueBy(FRESH_READ_MS);
      const near = due.filter(({ state }) => state === 'scheduled').map((one) => joinsAt(one, rules) - FRESH_READ_MS);
      return near.length === 0 ? undefined : Math.max(...near);
    },
  };
}
