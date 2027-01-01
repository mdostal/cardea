// The meeting the receptionist is in or is getting into, from the `meeting.state` events of the live
// panel's stream and the list of meetings. The events are live only, so a panel that opens in the middle
// of a meeting learns of it from the list; after that the events say what changed. One receptionist is
// in one meeting at a time.
import type { StreamEvent } from '../api/events';
import type { MeetingRow } from '../api/operations';

export interface LiveMeeting {
  id: string;
  /**
   * A code of `meeting.state`: joining, waiting, in_meeting, operator_asked, changing_room, in_room,
   * rejoining, sitting_in, left or failed.
   */
  state: string;
  reason?: string;
  /**
   * The receptionist cannot hear the meeting (`hearing_lost`, PANT-2804), and why; gone again at
   * `hearing_restored`, a move to another room, or the end. It never replaces the state.
   */
  deaf?: string;
  /** When that was told (PANT-4301). */
  deafAt?: string;
  /** The others in the meeting see no picture of it (`camera_lost`, PANT-4774); gone at `camera_restored` or the end. */
  unseen?: true;
  /**
   * The internal assistant sitting in stopped listening (`listening_stopped`, s18-sit-in), and why; told on top
   * of the state, and kept for the rest of the meeting.
   */
  stopped?: string;
  /**
   * It hosts the meeting and no person has come yet (`waiting_for_guest`, PANT-4933); gone at `guest_arrived` or the
   * end. `guestLate`: the owner was told that the guest has not come (the reason `no_show`).
   */
  waitingForGuest?: true;
  guestLate?: true;
  /** Over for the receptionist: nothing can be pressed any more. */
  over: boolean;
}

const UNDER_WAY: readonly string[] = [
  'joining',
  'waiting',
  'in_meeting',
  'operator_asked',
  'changing_room',
  'in_room',
  'rejoining',
  'sitting_in',
];
const OVER: readonly string[] = ['left', 'failed'];
/** Whether it can hear the meeting: told on top of the state, not instead of it. */
const HEARING: readonly string[] = ['hearing_lost', 'hearing_restored'];
/** It joins again: what the session before could not show says nothing about this one. */
const NEW_SESSION: readonly string[] = ['joining', 'rejoining'];
const NEW_ROOM: readonly string[] = ['changing_room', 'in_room'];

/** What the events say: the meeting that was under way last, or null when they tell of none. */
export function meetingFromEvents(events: readonly StreamEvent[]): LiveMeeting | null {
  let current = null as LiveMeeting | null;
  for (const event of events) {
    const { meetingId: id, type, data } = event;
    if (type !== 'meeting.state' || !id || typeof data.state !== 'string') continue;
    if (HEARING.includes(data.state)) {
      if (current?.id !== id || current.over) continue;
      const { deaf: _was, deafAt: _at, ...rest } = current;
      current =
        data.state === 'hearing_lost'
          ? { ...rest, deaf: typeof data.reason === 'string' ? data.reason : 'unknown', deafAt: event.at }
          : rest;
      continue;
    }
    if (data.state === 'camera_lost' || data.state === 'camera_restored') {
      if (current?.id !== id || current.over) continue;
      const { unseen: _was, ...rest } = current;
      current = data.state === 'camera_lost' ? { ...rest, unseen: true } : rest;
      continue;
    }
    if (data.state === 'waiting_for_guest' || data.state === 'guest_arrived') {
      if (current?.id !== id || current.over) continue;
      const { waitingForGuest: _was, guestLate: _late, ...rest } = current;
      current =
        data.state === 'waiting_for_guest'
          ? {
              ...rest,
              waitingForGuest: true,
              ...(data.reason === 'no_show' || current.guestLate ? { guestLate: true as const } : {}),
            }
          : rest;
      continue;
    }
    if (data.state === 'listening_stopped') {
      if (current?.id !== id || current.over) continue;
      current = { ...current, stopped: typeof data.reason === 'string' ? data.reason : 'unknown' };
      continue;
    }
    const over = OVER.includes(data.state);
    // A meeting that failed at the door without an event before it was never under way here.
    if (!UNDER_WAY.includes(data.state) && !(over && current?.id === id)) continue;
    const reason = typeof data.reason === 'string' ? { reason: data.reason } : {};
    // Still deaf in the same room; a new room, or the end, starts over.
    const kept =
      current?.id === id && current.deaf !== undefined && !over && !NEW_ROOM.includes(data.state)
        ? { deaf: current.deaf, ...(current.deafAt === undefined ? {} : { deafAt: current.deafAt }) }
        : {};
    const stopped = current?.id === id && current.stopped !== undefined && !over ? { stopped: current.stopped } : {};
    const unseen =
      current?.id === id && current.unseen && !over && !NEW_SESSION.includes(data.state)
        ? { unseen: true as const }
        : {};
    // Still waiting for the guest whatever else happens, until one comes or it is over.
    const guest =
      current?.id === id && current.waitingForGuest && !over
        ? { waitingForGuest: true as const, ...(current.guestLate ? { guestLate: true as const } : {}) }
        : {};
    current = { id, state: data.state, over, ...reason, ...kept, ...stopped, ...unseen, ...guest };
  }
  return current;
}

/** The meeting to show, its row and the row's place in the answer, which keys its outside text. */
export function currentMeeting(
  events: readonly StreamEvent[],
  rows: readonly MeetingRow[],
): { meeting: LiveMeeting; row: MeetingRow | undefined; index: number } | null {
  const listed = rows.find((row) => UNDER_WAY.includes(row.state));
  const meeting = meetingFromEvents(events) ?? (listed ? { id: listed.id, state: listed.state, over: false } : null);
  if (meeting === null) return null;
  const index = rows.findIndex((row) => row.id === meeting.id);
  return { meeting, row: rows[index], index };
}
