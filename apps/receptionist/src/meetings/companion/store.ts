// Where the internal assistant's switch is kept (s18-sit-in): the one module that reads and writes
// `meeting_companion` and `meeting_companion_series`. Holds a meeting id, an event uid and on or off only.
import type { MeetingSettings } from '../../settings/schema.js';
import type { Store } from '../../store/sqlite.js';

export const COMPANION_SWITCH = ['on', 'off'] as const;
export type CompanionSwitch = (typeof COMPANION_SWITCH)[number];
/** Where a meeting's switch comes from: its own, its series' rule, the role's setting, or the default (off). */
export type CompanionSource = 'meeting' | 'series' | 'setting' | 'default';

export interface MeetingCompanionStore {
  /** The meeting's own switch, or undefined when it follows its series and the setting. */
  get(meetingId: string): Promise<CompanionSwitch | undefined>;
  /** Stores the meeting's own switch; undefined deletes it, so the meeting follows its series and the setting. */
  set(meetingId: string, companion: CompanionSwitch | undefined): Promise<void>;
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
): Promise<{ companion: CompanionSwitch; source: CompanionSource }> {
  const own = await store.get(meeting.id);
  if (own !== undefined) return { companion: own, source: 'meeting' };
  if (await store.series(meeting.eventUid)) return { companion: 'on', source: 'series' };
  if (settings.sit_in === 'every_attended' && meeting.operatorAttends === true)
    return { companion: 'on', source: 'setting' };
  return { companion: 'off', source: 'default' };
}
