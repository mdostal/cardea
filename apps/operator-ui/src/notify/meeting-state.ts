// The three moments of a meeting that the operator is told about (j3-meetings-ui): one waits for them,
// one was missed, or the receptionist asks them to come. Each has a fixed text with the receptionist's
// slug; nothing is read from the event but its state, its meeting's id and its time, so no word of an
// invitation or of the meeting can reach a lock screen.
import type { StreamEvent } from '../api/events';

export const MEETING_CAUSES = ['held', 'missed', 'operator_asked'] as const;
export type MeetingCause = (typeof MEETING_CAUSES)[number];

export const MEETING_TEXTS: Readonly<Record<MeetingCause, { title: string; body: string; banner: string }>> = {
  held: { title: 'Cardea: a meeting waits for you', body: 'Approve or decline it', banner: 'A meeting waits for you' },
  missed: { title: 'Cardea: a meeting was missed', body: 'See why', banner: 'A meeting was missed' },
  operator_asked: {
    title: 'Cardea: you are asked to come to a meeting',
    body: 'Open the meeting',
    banner: 'You are asked to come to a meeting',
  },
};

export interface MeetingNews {
  meetingId: string;
  cause: MeetingCause;
}

export interface MeetingWatch {
  /** What this event is worth telling, once for each cause of each meeting; null for anything else. */
  observe(event: StreamEvent): MeetingNews | null;
}

const isCause = (state: unknown): state is MeetingCause => (MEETING_CAUSES as readonly unknown[]).includes(state);

export function createMeetingWatch(): MeetingWatch {
  const told = new Set<string>();
  return {
    observe({ type, meetingId, data }) {
      if (type !== 'meeting.state' || !meetingId || !isCause(data.state)) return null;
      const key = `${meetingId} ${data.state}`;
      if (told.has(key)) return null;
      told.add(key);
      return { meetingId, cause: data.state };
    },
  };
}
