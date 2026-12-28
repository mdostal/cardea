// The `meeting.state` events of what the calendar and the clock did to a stored meeting
// (j3-invite-auto-join): ids and enums only, never a title, an address or a way in. The runner
// publishes those of a meeting that is being joined.
import type { ConversationEventBus } from '../events/bus.js';
import type { MeetingState, MeetingStateData } from '../events/types.js';
import type { MeetingReason, MeetingStoreState, StoredMeeting } from './store.js';

/**
 * The event of each stored state. `skipped` has none of its own: to whoever follows a meeting it is a
 * meeting that will not be joined, as a cancelled one is, and the reason tells the two apart.
 */
const EVENT_OF: Partial<Record<MeetingStoreState, MeetingState>> = {
  held: 'held',
  scheduled: 'scheduled',
  missed: 'missed',
  cancelled: 'cancelled',
  skipped: 'cancelled',
  failed: 'failed',
};

export type PublishMeeting = (meeting: Pick<StoredMeeting, 'id' | 'state' | 'reason' | 'joinerId'>) => void;

export function meetingPublisher(scopeId: string, bus: Pick<ConversationEventBus, 'publishMeeting'>): PublishMeeting {
  return ({ id, state, reason, joinerId }) => {
    const event = EVENT_OF[state];
    if (event === undefined) return;
    const data = {
      state: event,
      ...(joinerId === null ? {} : { joinerId }),
      ...(reason === null ? {} : { reason: reason satisfies MeetingReason as MeetingStateData['reason'] }),
    } as MeetingStateData;
    try {
      bus.publishMeeting({ scopeId, meetingId: id, type: 'meeting.state', data });
    } catch {
      // An invalid event is counted by the bus and dropped; it never stops a meeting.
    }
  };
}
