// Whether the call screen's steps may run, from the gate (s24-listening-gate): the latest `screen.state` of the
// meeting on the stream, else what `screen.show` answered. Words from trusted codes only; who stopped it reads as
// the meeting state's words (s18-sit-in, `meetings/text.ts`).
import type { StreamEvent } from '../api/events';
import type { ScreenListening, ScreenShow } from '../api/operations';
import { REASONS, STATES } from '../meetings/text';

const CAUSES = ['stop_recording', 'asked_to_leave', 'objection', 'removed'] as const;
const VIA = ['sitting_in', 'hosting', 'capture'] as const;
const STOPS = ['not_in_call', 'listening_stopped', 'ended'] as const;

function oneOf<T extends string>(values: readonly T[], value: unknown): T | null {
  return values.includes(value as T) ? (value as T) : null;
}

/** The gate's state for meeting `id`, or null when nothing has told it yet. */
export function screenListening(
  events: readonly StreamEvent[],
  id: string,
  shown: { data: ScreenShow } | null,
): ScreenListening | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type !== 'screen.state' || event.meetingId !== id) continue;
    if (event.data.state === 'running') {
      // A step's own running figure or drop (s24-points) says nothing about the gate; only the gate names `via`.
      if (event.data.via === undefined) continue;
      return { state: 'listening', via: oneOf(VIA, event.data.via), reason: null, cause: null };
    }
    // A step stopped at the spend limit (s24-points) is not the gate stopping: it reads as no word on listening.
    const reason = oneOf(STOPS, event.data.reason);
    if (reason === null) continue;
    return { state: 'stopped', via: null, reason, cause: oneOf(CAUSES, event.data.cause) };
  }
  return shown?.data.listening ?? null;
}

/** Who stopped it, in s18's words; an objection reads as such. */
function causeText(cause: ScreenListening['cause']): string {
  if (cause === 'objection') return 'somebody objected to being heard';
  return (cause && REASONS[cause]) || 'somebody asked it to stop';
}

/** The line a stopped screen shows, or null while it listens. */
export function stoppedText(listening: ScreenListening | null): string | null {
  if (listening === null || listening.state === 'listening') return null;
  if (listening.reason === 'listening_stopped') {
    return `${STATES.listening_stopped}: ${causeText(listening.cause)}. It hears nothing more in this meeting.`;
  }
  if (listening.reason === 'ended') return 'Cardea is no longer in this call, so nothing new from it.';
  return 'Cardea is not in this call, so no notes from it';
}
