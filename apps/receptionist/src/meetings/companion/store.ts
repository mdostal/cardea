// Where the internal assistant's switch is kept (s18-sit-in): the one module that reads and writes
// `meeting_companion` and `meeting_companion_series`. Holds a meeting id, an event uid, on or off, and where a
// room line may go (s18-speak-up), only.
import type { CompanionRoomVoice, MeetingSettings } from '../../settings/schema.js';
import type { Store } from '../../store/sqlite.js';

export const COMPANION_SWITCH = ['on', 'off'] as const;
export type CompanionSwitch = (typeof COMPANION_SWITCH)[number];
/**
 * Where a room line may go in one meeting (s18-speak-up, proposed D127): nowhere, aloud, or the meeting chat.
 * It only narrows what the role's `meetings.companion.room_voice` allows; a meeting without one follows the
 * role, aloud.
 */
export const COMPANION_ROOM = ['private', 'voice', 'chat'] as const;
export type CompanionRoom = (typeof COMPANION_ROOM)[number];
/** What `meetings.companion` takes: on or off, or on with where a room line may go. */
export const COMPANION_CHOICE = [...COMPANION_SWITCH, ...COMPANION_ROOM] as const;
export type CompanionChoice = (typeof COMPANION_CHOICE)[number];
export const isCompanionRoom = (value: string): value is CompanionRoom =>
  (COMPANION_ROOM as readonly string[]).includes(value);
/** Where a meeting's switch comes from: its own, its series' rule, the role's setting, or the default (off). */
export type CompanionSource = 'meeting' | 'series' | 'setting' | 'default';

export interface MeetingCompanionStore {
  /** The meeting's own switch, or undefined when it follows its series and the setting. */
  get(meetingId: string): Promise<CompanionSwitch | undefined>;
  /** Stores the meeting's own switch; undefined deletes it, so the meeting follows its series and the setting. */
  set(meetingId: string, companion: CompanionSwitch | undefined): Promise<void>;
  /** The meeting's own room choice, or undefined when it follows the role. */
  room(meetingId: string): Promise<CompanionRoom | undefined>;
  /** Stores the meeting's room choice with the switch on. */
  setRoom(meetingId: string, room: CompanionRoom): Promise<void>;
  /** True when a rule on the invitation switched it on for every meeting of the series. */
  series(eventUid: string): Promise<boolean>;
  setSeries(eventUid: string, on: boolean): Promise<void>;
}

export function createMeetingCompanionStore(db: Store, now: () => number = Date.now): MeetingCompanionStore {
  const at = () => new Date(now()).toISOString();
  return {
    async get(meetingId) {
      const row = await db.get<{ companion: CompanionSwitch }>(
        'select companion from meeting_companion where meeting_id = ?',
        [meetingId],
      );
      return row?.companion;
    },
    async set(meetingId, companion) {
      if (companion === undefined) {
        await db.run('delete from meeting_companion where meeting_id = ?', [meetingId]);
        return;
      }
      await db.run(
        `insert into meeting_companion (meeting_id, companion, set_at) values (?, ?, ?)
           on conflict (meeting_id) do update set companion = excluded.companion, set_at = excluded.set_at`,
        [meetingId, companion, at()],
      );
    },
    async room(meetingId) {
      const row = await db.get<{ room: CompanionRoom | null }>(
        'select room from meeting_companion where meeting_id = ?',
        [meetingId],
      );
      return row?.room ?? undefined;
    },
    async setRoom(meetingId, room) {
      await db.run(
        `insert into meeting_companion (meeting_id, companion, room, set_at) values (?, 'on', ?, ?)
           on conflict (meeting_id) do update set companion = 'on', room = excluded.room, set_at = excluded.set_at`,
        [meetingId, room, at()],
      );
    },
    async series(eventUid) {
      return (
        (await db.get<{ event_uid: string }>('select event_uid from meeting_companion_series where event_uid = ?', [
          eventUid,
        ])) !== undefined
      );
    },
    async setSeries(eventUid, on) {
      if (!on) {
        await db.run('delete from meeting_companion_series where event_uid = ?', [eventUid]);
        return;
      }
      await db.run(
        `insert into meeting_companion_series (event_uid, set_at) values (?, ?)
           on conflict (event_uid) do update set set_at = excluded.set_at`,
        [eventUid, at()],
      );
    },
  };
}

/**
 * A meeting's switch: its own if the operator set one, else on when its series is switched on, else on for
 * a meeting the operator attends when the role sits in on every one, else off (proposed D118, default 3a).
 */
export async function companionOf(
  store: MeetingCompanionStore,
  meeting: { id: string; eventUid: string; operatorAttends?: boolean },
  settings: Pick<MeetingSettings['companion'], 'sit_in'>,
): Promise<{ companion: CompanionSwitch; source: CompanionSource; room: CompanionRoom }> {
  const room = (await store.room(meeting.id)) ?? 'voice';
  const own = await store.get(meeting.id);
  if (own !== undefined) return { companion: own, source: 'meeting', room };
  if (await store.series(meeting.eventUid)) return { companion: 'on', source: 'series', room };
  if (settings.sit_in === 'every_attended' && meeting.operatorAttends === true)
    return { companion: 'on', source: 'setting', room };
  return { companion: 'off', source: 'default', room };
}

/**
 * Whether a room line may be said or posted in one meeting, and how (s18-speak-up): the narrower of the role's
 * room voice and the meeting's room choice. Undefined when the role's is off or the meeting's is private.
 */
export function roomOutputOf(
  roomVoice: CompanionRoomVoice,
  room: CompanionRoom,
): { mode: 'ask' | 'auto'; via: 'voice' | 'chat' } | undefined {
  if (roomVoice === 'off' || room === 'private') return undefined;
  return { mode: roomVoice, via: room };
}
