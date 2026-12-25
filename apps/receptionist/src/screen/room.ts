// What the operator's call screen reads besides the meeting record (s24-screen-shell): the latest roster of each
// meeting the assistant is in and the private notes of the inside step, kept in memory from the operator-only bus
// channels (`meeting.people`, `companion.note`). Nothing here is written to disk: a restart forgets it, and the
// next roster change brings it back. One receptionist never reads another's (D10): the bus scope is the slug.
import type { ConversationEventBus } from '../events/bus.js';
import {
  type CompanionNoteEvent,
  type MeetingPeopleEvent,
  type ScreenNoteChange,
  type UntrustedText,
  untrustedText,
} from '../events/types.js';
import { type CallWall, createCallWall } from '../meetings/companion/wall.js';
import { createScreenGate, type ScreenGate, type ScreenListening } from './gate.js';

/** The meetings kept per receptionist, the latest first; an older one is forgotten. */
export const SCREEN_MEETINGS_KEPT = 8;
/** The notes kept per meeting, the latest; the inside step writes far fewer (`notes_limit`). */
export const SCREEN_NOTES_KEPT = 50;

export interface ScreenPeople {
  names: UntrustedText[];
  people: number;
  recorders: number;
  complete: boolean;
  at: string;
}

export interface ScreenNote {
  id: string;
  kind: CompanionNoteEvent['data']['kind'];
  note?: UntrustedText;
  at: string;
}

export interface ScreenMeeting {
  people?: ScreenPeople;
  notes: ScreenNote[];
}

/** One change to an operator's own note, as every open screen is told of it (s24-own-notes). */
export interface OwnNoteChange {
  noteId: string;
  change: ScreenNoteChange;
  pinned: boolean;
  /** The note's text after the change; empty for a deleted note. */
  text: string;
}

/** One receptionist's view: undefined for a meeting this process has seen nothing of. */
export interface ScreenAccess {
  meeting(meetingId: string): ScreenMeeting | undefined;
  /** Whether the screen's steps may run in the meeting, and why not (s24-listening-gate). */
  listening(meetingId: string): ScreenListening;
  /**
   * Tells every open screen of `meetingId` about an own note. The text is registered with the call's wall
   * (`InsideOutput.register`) before anything is published, so the outside step can never carry it out (S24.21).
   */
  ownNote(meetingId: string, change: OwnNoteChange): void;
  /** The call's wall: what the outside step checks its input against. One per meeting, created on first use. */
  wall(meetingId: string): CallWall;
}

export interface ScreenRoom {
  /** Keeps `slug`'s rosters and notes from now on; called when its receptionist starts in this process. */
  watch(slug: string): void;
  access(slug: string): ScreenAccess;
  /** The gate every screen step asks before it runs (s24-listening-gate). */
  readonly gate: ScreenGate;
  close(): void;
}

function namesOf(event: MeetingPeopleEvent): UntrustedText[] {
  return Object.entries(event.untrusted)
    .map(([key, text]) => [Number(key.slice(6, -1)), text] as const)
    .sort(([a], [b]) => a - b)
    .map(([, text]) => text);
}

/** Follows the operator-only channels of every receptionist `watch` names; a later `access` watches too. */
export function createScreenRoom(
  bus: Pick<ConversationEventBus, 'subscribePeople' | 'subscribeCompanion' | 'subscribeMeetings' | 'publishScreen'>,
  gate: ScreenGate = createScreenGate(bus),
): ScreenRoom {
  const kept = new Map<string, Map<string, ScreenMeeting>>();
  const stops = new Map<string, () => void>();
  // Walls are kept apart from the rosters: a meeting dropped from the screen's list keeps its wall.
  const walls = new Map<string, Map<string, CallWall>>();

  const wallOf = (slug: string, meetingId: string): CallWall => {
    const meetings = walls.get(slug) ?? new Map<string, CallWall>();
    walls.set(slug, meetings);
    const found = meetings.get(meetingId) ?? createCallWall();
    meetings.set(meetingId, found);
    return found;
  };

  const meetingOf = (slug: string, meetingId: string): ScreenMeeting => {
    const meetings = kept.get(slug) ?? new Map<string, ScreenMeeting>();
    kept.set(slug, meetings);
    const found = meetings.get(meetingId) ?? { notes: [] };
    // Re-inserted so the map's order is the latest first from its end.
    meetings.delete(meetingId);
    meetings.set(meetingId, found);
    for (const old of [...meetings.keys()].slice(0, Math.max(0, meetings.size - SCREEN_MEETINGS_KEPT)))
      meetings.delete(old);
    return found;
  };

  const watch = (slug: string) => {
    gate.watch(slug);
    if (stops.has(slug)) return;
    const people = bus.subscribePeople({ scopeId: slug }, (event) => {
      meetingOf(slug, event.meetingId).people = {
        names: namesOf(event),
        people: event.data.people,
        recorders: event.data.recorders,
        complete: event.data.complete,
        at: event.at,
      };
    });
    const notes = bus.subscribeCompanion({ scopeId: slug }, (event) => {
      if (event.type !== 'companion.note') return;
      const meeting = meetingOf(slug, event.meetingId);
      meeting.notes = [
        ...meeting.notes.filter((n) => n.id !== event.data.noteId),
        {
          id: event.data.noteId,
          kind: event.data.kind,
          ...(event.untrusted.note === undefined ? {} : { note: event.untrusted.note }),
          at: event.at,
        },
      ].slice(-SCREEN_NOTES_KEPT);
    });
    stops.set(slug, () => {
      people();
      notes();
    });
  };

  return {
    watch,
    access(slug) {
      watch(slug);
      return {
        meeting: (meetingId) => kept.get(slug)?.get(meetingId),
        listening: (meetingId) => gate.listening(slug, meetingId),
        wall: (meetingId) => wallOf(slug, meetingId),
        ownNote(meetingId, change) {
          // Register first: a note that is published is always one the wall already knows.
          if (change.text !== '') wallOf(slug, meetingId).register(change.text);
          bus.publishScreen({
            scopeId: slug,
            meetingId,
            type: 'screen.note',
            audience: 'operator_only',
            data: { noteId: change.noteId, change: change.change, pinned: change.pinned },
            untrusted: { text: untrustedText(change.text, 'operator') },
          });
        },
      };
    },
    gate,
    close() {
      gate.close();
      for (const stop of stops.values()) stop();
      stops.clear();
      kept.clear();
      walls.clear();
    },
  };
}
