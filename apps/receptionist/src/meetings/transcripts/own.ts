// Which time in a room is this meeting's (PANT-4313). Rooms are used back to back, so the service's transcript of one
// may hold the words of the meeting before it or after it. Those are never taken: in doubt nothing is, because a
// missing line is a small fault and another meeting's line a large one. `ownTime` says it from what Cardea knows of the
// room, `ownSessions` from what the service knows of who met there. Times are epoch ms.

const MINUTE = 60_000;
/** People come this early at most, and leave this late. */
export const MARGIN_MS = 5 * MINUTE;
/** With no earlier meeting known, whoever came this early and stayed came for this one. */
const EARLY_MS = 15 * MINUTE;
/** One joined by hand leaves for the next meeting only once that has begun: this long in it is not in it. */
export const MAKES_ROOM_MS = 30_000;
/** The service shows everything about a meeting by then. */
export const SETTLED_MS = 10 * MINUTE;

export interface OwnTime {
  startsAt: number;
  /** Only what was said from `from` on and before `to`. */
  from: number;
  to: number;
  /** A session that ends by then only ran over from before. */
  underWay: number;
  /** A session that begins from then on is of the next meeting. */
  beginsBy: number;
  /** Whoever comes in from then on comes for the next meeting. */
  newcomers: number;
  /** Cardea itself was in the room from then on, or the operator sent it in then. */
  since?: number;
  /** The meeting before it that Cardea knows of was over then. */
  earlierUntil?: number;
  /** Somebody said no in a meeting before it, which was over then. */
  noUntil?: number;
}

/** Another entry for the same room. */
export interface RoomEntry {
  byHand: boolean;
  startsAt: number;
  endsAt: number;
  /** Later than planned when Cardea was in there for longer. */
  overAt: number;
  saidNo: boolean;
}

export interface MeetingTime {
  byHand: boolean;
  startsAt: number;
  endsAt: number;
  overAt: number;
  /** Cardea was out before it was over, as far as it knows. */
  wentOn: boolean;
  since?: number | undefined;
  /** Nothing said later is fetched. */
  notAfter?: number | undefined;
}

const least = (times: readonly number[]) => Math.min(Number.POSITIVE_INFINITY, ...times);

export function ownTime(meeting: MeetingTime, others: readonly RoomEntry[]): OwnTime {
  const { byHand, startsAt, overAt, wentOn } = meeting;
  const since = byHand ? startsAt : meeting.since;
  const end = wentOn ? Math.max(overAt, meeting.endsAt) : overAt;
  // Another entry for this very meeting is no neighbour of it; a no there is found by `wordOfTwins`. It is this very
  // meeting only when the two overlap: one that was over by its start is an earlier meeting, however close it was.
  const overlaps = (one: RoomEntry) =>
    one.startsAt < (byHand ? end : meeting.endsAt) &&
    (one.byHand ? one.overAt > startsAt + MAKES_ROOM_MS : one.endsAt > startsAt);
  const apart = others.filter((one) => {
    if (Math.abs(one.startsAt - startsAt) < MARGIN_MS) return !overlaps(one);
    if (one.byHand) return one.startsAt < startsAt || one.startsAt >= end;
    return !(one.startsAt < startsAt && one.endsAt >= (byHand ? startsAt + 1 : meeting.endsAt));
  });
  const before = apart.filter((one) => one.startsAt < startsAt);
  const next = least(apart.filter((one) => one.startsAt > startsAt).map((one) => one.startsAt));
  const earlierUntil = -least(before.map((one) => -one.overAt));
  const noUntil = -least(before.filter(({ saidNo }) => saidNo).map((one) => -one.overAt));

  /** In a short meeting the last minutes are not most of it. */
  const lastOf = (over: number) => Math.max(over - MARGIN_MS, (startsAt + over) / 2);
  const stayed = since !== undefined && !wentOn;
  const newcomers = Math.min(byHand ? Number.POSITIVE_INFINITY : stayed ? end : lastOf(end), lastOf(next));
  return {
    startsAt,
    from: Math.max(least([startsAt - MARGIN_MS, since ?? startsAt]), earlierUntil),
    to: least([end + MARGIN_MS, next, meeting.notAfter ?? Number.POSITIVE_INFINITY]),
    underWay: Math.min(startsAt + MARGIN_MS, (startsAt + Math.min(end, next)) / 2),
    beginsBy: byHand ? Math.min(newcomers, Math.max(startsAt, overAt) + MARGIN_MS) : newcomers,
    newcomers,
    ...(since === undefined ? {} : { since }),
    ...(before.length === 0 ? {} : { earlierUntil }),
    ...(noUntil === Number.NEGATIVE_INFINITY ? {} : { noUntil }),
  };
}

/** People were in the room without a break; `to` is undefined while they are. */
export interface Session {
  from: number;
  to: number | undefined;
  /** When each of them came in first, and was out for good; undefined while they are in. */
  people: readonly { came: number; left?: number | undefined }[];
}

type Part = { from: number; to: number } | 'not_held' | 'earlier_no' | undefined;

/** What of one session is this meeting's; undefined for one at another time. */
function partOf(own: OwnTime, session: Session): Part {
  const over = session.to ?? Number.POSITIVE_INFINITY;
  if (over <= own.from || session.from >= own.to) return undefined;
  if (session.from >= own.beginsBy) return 'not_held';
  const wasIn = own.since !== undefined && own.since < over;
  let { from } = own;
  if (session.from < own.from) {
    if (own.noUntil !== undefined && session.from < own.noUntil) return 'earlier_no';
    if (!wasIn && over <= own.underWay) return 'not_held';
    // It began long before: this meeting's only from when somebody came in for it.
    if (session.from < own.startsAt - MARGIN_MS) {
      const known = own.earlierUntil !== undefined && own.earlierUntil > session.from;
      // Who opened it no earlier than people come early opened it for this one, so the minutes before count as well.
      const opened = !known && session.from >= own.startsAt - EARLY_MS;
      const earliest = opened ? own.from : Math.max(own.from, own.startsAt);
      const signs = session.people
        .filter(({ came, left }) =>
          known ? came >= earliest : came >= own.startsAt - EARLY_MS && (left === undefined || left > own.startsAt),
        )
        .map(({ came }) => came);
      from = Math.max(earliest, least(wasIn ? [...signs, own.since as number] : signs));
    }
  }
  const to = Math.min(own.to, least(session.people.map(({ came }) => came).filter((at) => at >= own.newcomers)));
  return from < to ? { from, to } : 'not_held';
}

export type OwnSessions<T> =
  | { kind: 'own'; sessions: { session: T; from: number; to: number }[] }
  | { kind: 'none'; reason: 'not_ready' | 'not_held' | 'earlier_no' };

/** The sessions of a room that are this meeting's, each with the time that is. */
export function ownSessions<T extends Session>(own: OwnTime, sessions: readonly T[], now: number): OwnSessions<T> {
  const parts = sessions.flatMap((session) => {
    const part = partOf(own, session);
    return part === undefined ? [] : [{ session, part }];
  });
  const mine = parts.flatMap(({ session, part }) => (typeof part === 'object' ? [{ session, ...part }] : []));
  // With a session that began in its own time, one from before was the earlier meeting's.
  const fresh = mine.filter(({ session }) => session.from >= own.from);
  if (mine.length > 0) return { kind: 'own', sessions: fresh.length > 0 ? fresh : mine };
  if (parts.some(({ part }) => part === 'earlier_no')) return { kind: 'none', reason: 'earlier_no' };
  return { kind: 'none', reason: parts.length > 0 && now >= own.to + SETTLED_MS ? 'not_held' : 'not_ready' };
}
