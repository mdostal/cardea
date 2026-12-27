// The operator's own notes and the call's wall (s24-own-notes S24.21; the wall of s18-room-writer, proposed D120).
// An own note is inside text. The outside step has no field for one; this is the net behind that: as the assistant
// sits in with a line that may reach the room, the meeting's notes go to the wall its outside step checks against,
// and so does every note added or edited from then on. A note kept by another process (the CLI) during the call is
// read at the next sit-in.
import type { ConversationEventBus } from '../events/bus.js';
import type { InsideOutput } from '../meetings/companion/wall.js';
import type { Store } from '../store/sqlite.js';
import { createScreenNoteStore } from './notes.js';

/** Registers the meeting's own notes with `wall`, now and as they change, until the returned stop is called. */
export async function ownNotesToWall(
  deps: { bus: Pick<ConversationEventBus, 'subscribeScreen'>; store: Store },
  slug: string,
  meetingId: string,
  wall: InsideOutput,
): Promise<() => void> {
  // Following first: a note added while the kept ones are read is not missed.
  const stop = deps.bus.subscribeScreen({ scopeId: slug }, (event) => {
    if (event.type !== 'screen.note' || event.meetingId !== meetingId) return;
    const text = event.untrusted.text?.text;
    if (text !== undefined && text !== '') wall.register(text);
  });
  try {
    for (const note of await createScreenNoteStore(deps.store).list(meetingId)) wall.register(note.text);
  } catch (error) {
    stop();
    throw error;
  }
  return stop;
}
