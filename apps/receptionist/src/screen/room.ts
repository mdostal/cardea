// What the operator's call screen reads besides the meeting record (s24-screen-shell): the latest roster of each
// meeting the assistant is in and the private notes of the inside step, kept in memory from the operator-only bus
// channels (`meeting.people`, `companion.note`). Nothing here is written to disk: a restart forgets it, and the
// next roster change brings it back. One receptionist never reads another's (D10): the bus scope is the slug.
//
// The points step's output (s24-points) is kept the same way from the screen's own channel: the quick points with
// whether the operator hid or pinned each, the agreed and open list, the candidates and the spend so far. The room
// also holds each meeting's call wall and its one spend per call, which every screen step of the meeting shares.
//
// The operator's questions and Cardea's answers (s24-ask-cardea) are kept the same way, and the room holds each
// meeting's ask step, so a `screen.ask` from the CLI or the API reaches the step of the call it names.

import type { Lookup } from '../contracts/lookup.js';
import type { ConversationEventBus } from '../events/bus.js';
import {
  type CompanionNoteEvent,
  type MeetingPeopleEvent,
  type ScreenAgendaKind,
  type ScreenAnswerState,
  type ScreenEvent,
  type ScreenNoteChange,
  type UntrustedText,
  untrustedText,
} from '../events/types.js';
import { type CallWall, createCallWall } from '../meetings/companion/wall.js';
import type { AskResult, AskStep } from './ask.js';
import { createScreenGate, type ScreenGate, type ScreenListening, SEAT_GONE } from './gate.js';
import { runLookup, type ScreenLookup } from './lookup.js';
import { createScreenSpend, type ScreenSpend } from './spend.js';

/** The meetings kept per receptionist, the latest first; an older one is forgotten. */
export const SCREEN_MEETINGS_KEPT = 8;
/** The notes kept per meeting, the latest; the inside step writes far fewer (`notes_limit`). */
export const SCREEN_NOTES_KEPT = 50;
/** The quick points kept per meeting, the latest; the points step writes at most 180 in a call (60 runs of 3). */
export const SCREEN_POINTS_KEPT = 200;
/** The candidates kept per meeting, the latest. */
export const SCREEN_CANDIDATES_KEPT = 50;
/** The lookups kept per meeting, the latest; the step runs at most 10 in a call, refusals are kept too. */
export const SCREEN_LOOKUPS_KEPT = 30;
/** The questions kept per meeting with their answers, the latest; the ask step answers at most 20 in a call. */
export const SCREEN_ASKS_KEPT = 40;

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

export interface ScreenPoint {
  id: string;
  lines: number[];
  text?: UntrustedText;
  hidden: boolean;
  pinned: boolean;
  at: string;
}

export interface ScreenItem {
  id: string;
  kind: ScreenAgendaKind;
  lines: number[];
  text?: UntrustedText;
  at: string;
}

export interface ScreenCandidate {
  id: string;
  lines: number[];
  text?: UntrustedText;
  at: string;
}

/** One question to Cardea and, once it came, its answer; `thinking` until then. */
export interface ScreenAsk {
  id: string;
  question?: UntrustedText;
  state: 'thinking' | ScreenAnswerState;
  answer?: UntrustedText;
  lines: number[];
  entries: string[];
  at: string;
}

/** The screen's spend in the call so far, and whether the model steps stopped at the limit. */
export interface ScreenSpent {
  spentCents: number;
  limitCents: number;
  stopped: boolean;
}

export interface ScreenMeeting {
  people?: ScreenPeople;
  notes: ScreenNote[];
  points: ScreenPoint[];
  items: ScreenItem[];
  candidates: ScreenCandidate[];
  lookups: ScreenLookup[];
  asks: ScreenAsk[];
  spend?: ScreenSpent;
}

/** What the operator changes on one of Cardea's points: hide or pin it, or undo either. Never its text. */
export type ScreenPointChange = { hidden: boolean } | { pinned: boolean };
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
   * Hides or pins one of Cardea's points (s24-points): publishes the point again with the same id and no text.
   * Undefined when the room holds no such point.
   */
  point(meetingId: string, pointId: string, change: ScreenPointChange): ScreenPoint | undefined;
  /**
   * Tells every open screen of `meetingId` about an own note. A meeting's outside step hears of it on the same
   * channel and registers the text with the wall it checks against (`notes-wall.ts`, S24.21).
   */
  ownNote(meetingId: string, change: OwnNoteChange): void;
  /**
   * Looks up one host heard in the meeting, or the candidate `candidateId` names (s24-research), through `lookup`,
   * under the listening gate and the meeting's one spend. Resolves with the lookup's last state; `pending` is
   * published at once.
   */
  lookup(meetingId: string, request: ScreenLookupRequest, lookup: Lookup, limitCents: number): Promise<ScreenLookup>;
  /**
   * Hands the operator's question to the meeting's ask step (s24-ask-cardea). `no_step` when no step of this process
   * sits in the meeting (no model, no call screen, or Cardea is not there).
   */
  ask(meetingId: string, question: string): AskResult | { state: 'no_step' };
  /**
   * The same for a page others may see, such as the panel in Google Meet (PANT-4315): the answer comes from what was
   * said, the points and the agenda alone. This list is the whole of it; a source the ask step gets later is not in it.
   */
  askShared(meetingId: string, question: string): AskResult | { state: 'no_step' };
}

/** What to look up: typed or heard text with a host in it, one of the meeting's candidates, or both. */
export interface ScreenLookupRequest {
  text?: string;
  candidateId?: string;
}

export interface ScreenRoom {
  /** Keeps `slug`'s rosters and notes from now on; called when its receptionist starts in this process. */
  watch(slug: string): void;
  access(slug: string): ScreenAccess;
  /** The gate every screen step asks before it runs (s24-listening-gate). */
  readonly gate: ScreenGate;
  /**
   * The meeting's one call wall: every string a screen step writes and every own note is registered with it before it
   * is published. Dropped, with the spend, when the seat leaves the meeting for good.
   */
  wall(slug: string, meetingId: string): CallWall;
  /** The meeting's one spend for every screen step; the limit is read when it is first asked for. */
  spend(slug: string, meetingId: string, limitCents: number): ScreenSpend;
  /** Makes `step` the meeting's ask step, which `ScreenAccess.ask` reaches; the returned function lets it go. */
  attachAsk(slug: string, meetingId: string, step: Pick<AskStep, 'ask'>): () => void;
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
  bus: Pick<
    ConversationEventBus,
    'subscribePeople' | 'subscribeCompanion' | 'subscribeMeetings' | 'subscribeScreen' | 'publishScreen'
  >,
  gate: ScreenGate = createScreenGate(bus),
): ScreenRoom {
  const kept = new Map<string, Map<string, ScreenMeeting>>();
  const stops = new Map<string, () => void>();
  const walls = new Map<string, CallWall>();
  const spends = new Map<string, ScreenSpend>();
  let lookups = 0;
  const askSteps = new Map<string, Pick<AskStep, 'ask'>>();
  /** One map per kind, keyed by slug and meeting, the latest last; the oldest is forgotten. */
  const perMeeting = <T>(map: Map<string, T>, slug: string, meetingId: string, make: () => T): T => {
    const key = JSON.stringify([slug, meetingId]);
    const found = map.get(key) ?? make();
    map.delete(key);
    map.set(key, found);
    for (const old of [...map.keys()].slice(0, Math.max(0, map.size - SCREEN_MEETINGS_KEPT * 4))) map.delete(old);
    return found;
  };

  const meetingOf = (slug: string, meetingId: string): ScreenMeeting => {
    const meetings = kept.get(slug) ?? new Map<string, ScreenMeeting>();
    kept.set(slug, meetings);
    const found = meetings.get(meetingId) ?? {
      notes: [],
      points: [],
      items: [],
      candidates: [],
      lookups: [],
      asks: [],
    };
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
    const screen = bus.subscribeScreen({ scopeId: slug }, (event) => onScreen(slug, event));
    // The wall holds what was said in the call, and the spend is per call: both go when the seat leaves for good.
    const meetings = bus.subscribeMeetings({ scopeId: slug }, (event) => {
      if (!SEAT_GONE.has(event.data.state)) return;
      const key = JSON.stringify([slug, event.meetingId]);
      walls.delete(key);
      spends.delete(key);
    });
    stops.set(slug, () => {
      people();
      notes();
      screen();
      meetings();
    });
  };

  const onScreen = (slug: string, event: ScreenEvent) => {
    // The operator's own notes are read from the receptionist's file (screen.show), never kept here.
    if (event.type === 'screen.note') return;
    if (event.type === 'screen.state') {
      if (event.data.spentCents === undefined || event.data.limitCents === undefined) return;
      const meeting = meetingOf(slug, event.meetingId);
      meeting.spend = {
        spentCents: event.data.spentCents,
        limitCents: event.data.limitCents,
        stopped: (meeting.spend?.stopped ?? false) || event.data.reason === 'spend_limit',
      };
      return;
    }
    const meeting = meetingOf(slug, event.meetingId);
    if (event.type === 'screen.point') {
      const earlier = meeting.points.find((p) => p.id === event.data.pointId);
      const text = event.untrusted.text ?? earlier?.text;
      const point: ScreenPoint = {
        id: event.data.pointId,
        lines: event.data.lines,
        ...(text === undefined ? {} : { text }),
        hidden: event.data.hidden ?? earlier?.hidden ?? false,
        pinned: event.data.pinned ?? earlier?.pinned ?? false,
        at: earlier?.at ?? event.at,
      };
      meeting.points =
        earlier === undefined
          ? [...meeting.points, point].slice(-SCREEN_POINTS_KEPT)
          : meeting.points.map((p) => (p.id === point.id ? point : p));
    } else if (event.type === 'screen.agenda') {
      const rest = meeting.items.filter((item) => item.id !== event.data.itemId);
      if (event.data.change === 'dropped') {
        meeting.items = rest;
        return;
      }
      const earlier = meeting.items.find((item) => item.id === event.data.itemId);
      const text = event.untrusted.text ?? earlier?.text;
      meeting.items = [
        ...rest,
        {
          id: event.data.itemId,
          kind: event.data.kind,
          lines: event.data.lines,
          ...(text === undefined ? {} : { text }),
          at: event.at,
        },
      ];
    } else if (event.type === 'screen.candidate') {
      meeting.candidates = [
        ...meeting.candidates.filter((c) => c.id !== event.data.candidateId),
        {
          id: event.data.candidateId,
          lines: event.data.lines,
          ...(event.untrusted.text === undefined ? {} : { text: event.untrusted.text }),
          at: event.at,
        },
      ].slice(-SCREEN_CANDIDATES_KEPT);
    } else if (event.type === 'screen.lookup') {
      const earlier = meeting.lookups.find((l) => l.id === event.data.lookupId);
      const host = event.untrusted.host ?? earlier?.host;
      const lookup: ScreenLookup = {
        id: event.data.lookupId,
        state: event.data.state,
        ...(event.data.reason === undefined ? {} : { reason: event.data.reason }),
        ...(event.data.candidateId === undefined ? {} : { candidateId: event.data.candidateId }),
        ...(host === undefined ? {} : { host }),
        ...(event.untrusted.description === undefined ? {} : { description: event.untrusted.description }),
        at: event.at,
      };
      meeting.lookups =
        earlier === undefined
          ? [...meeting.lookups, lookup].slice(-SCREEN_LOOKUPS_KEPT)
          : meeting.lookups.map((l) => (l.id === lookup.id ? lookup : l));
    } else if (event.type === 'screen.ask') {
      if (meeting.asks.some((a) => a.id === event.data.askId)) return;
      meeting.asks = [
        ...meeting.asks,
        {
          id: event.data.askId,
          ...(event.untrusted.text === undefined ? {} : { question: event.untrusted.text }),
          state: 'thinking' as const,
          lines: [],
          entries: [],
          at: event.at,
        },
      ].slice(-SCREEN_ASKS_KEPT);
    } else if (event.type === 'screen.answer') {
      const earlier = meeting.asks.find((a) => a.id === event.data.askId);
      const answered: ScreenAsk = {
        id: event.data.askId,
        ...(earlier?.question === undefined ? {} : { question: earlier.question }),
        state: event.data.state,
        ...(event.untrusted.text === undefined ? {} : { answer: event.untrusted.text }),
        lines: event.data.lines,
        entries: event.data.entries,
        at: earlier?.at ?? event.at,
      };
      meeting.asks =
        earlier === undefined
          ? [...meeting.asks, answered].slice(-SCREEN_ASKS_KEPT)
          : meeting.asks.map((a) => (a.id === answered.id ? answered : a));
    }
  };

  const wallOf = (slug: string, meetingId: string) => {
    watch(slug);
    return perMeeting(walls, slug, meetingId, createCallWall);
  };
  const spendOf = (slug: string, meetingId: string, limitCents: number) => {
    watch(slug);
    return perMeeting(spends, slug, meetingId, () => createScreenSpend(bus, { scopeId: slug, meetingId }, limitCents));
  };

  return {
    watch,
    access(slug) {
      watch(slug);
      return {
        meeting: (meetingId) => kept.get(slug)?.get(meetingId),
        listening: (meetingId) => gate.listening(slug, meetingId),
        point(meetingId, pointId, change) {
          const found = kept
            .get(slug)
            ?.get(meetingId)
            ?.points.find((p) => p.id === pointId);
          if (found === undefined) return undefined;
          // Through the bus, so every open screen and this room hear the same change.
          bus.publishScreen({
            scopeId: slug,
            meetingId,
            type: 'screen.point',
            audience: 'operator_only',
            data: {
              pointId,
              lines: found.lines,
              hidden: 'hidden' in change ? change.hidden : found.hidden,
              pinned: 'pinned' in change ? change.pinned : found.pinned,
            },
            untrusted: {},
          });
          return kept
            .get(slug)
            ?.get(meetingId)
            ?.points.find((p) => p.id === pointId);
        },
        ownNote(meetingId, change) {
          bus.publishScreen({
            scopeId: slug,
            meetingId,
            type: 'screen.note',
            audience: 'operator_only',
            data: { noteId: change.noteId, change: change.change, pinned: change.pinned },
            untrusted: { text: untrustedText(change.text, 'operator') },
          });
        },
        lookup(meetingId, request, lookup, limitCents) {
          const candidate =
            request.candidateId !== undefined
              ? kept
                  .get(slug)
                  ?.get(meetingId)
                  ?.candidates.find((c) => c.id === request.candidateId)
              : undefined;
          lookups += 1;
          // Resolves with what the room kept, so a read of the meeting and the answer agree (the event's time).
          const keptOf = (last: ScreenLookup) =>
            kept
              .get(slug)
              ?.get(meetingId)
              ?.lookups.find((l) => l.id === last.id) ?? last;
          return runLookup(
            { bus, gate, wall: wallOf(slug, meetingId), spend: spendOf(slug, meetingId, limitCents), lookup },
            {
              slug,
              meetingId,
              // Unique past a restart too: the open screens keep what they heard.
              lookupId: `l${Date.now().toString(36)}-${lookups}`,
              text: request.text ?? candidate?.text?.text ?? '',
              ...(request.candidateId === undefined ? {} : { candidateId: request.candidateId }),
            },
          ).then(keptOf);
        },
        ask(meetingId, question) {
          const step = askSteps.get(JSON.stringify([slug, meetingId]));
          return step === undefined ? { state: 'no_step' } : step.ask(question);
        },
        askShared(meetingId, question) {
          const step = askSteps.get(JSON.stringify([slug, meetingId]));
          const seen = kept.get(slug)?.get(meetingId);
          const only = [...(seen?.points.filter(({ hidden }) => !hidden) ?? []), ...(seen?.items ?? [])].flatMap(
            ({ id, text }) => (text === undefined ? [] : [{ id: `p:${id}`, text: text.text }]),
          );
          return step === undefined ? { state: 'no_step' } : step.ask(question, only);
        },
      };
    },
    gate,
    wall: wallOf,
    spend: spendOf,
    attachAsk(slug, meetingId, step) {
      watch(slug);
      const key = JSON.stringify([slug, meetingId]);
      perMeeting(askSteps, slug, meetingId, () => step);
      askSteps.set(key, step);
      return () => {
        if (askSteps.get(key) === step) askSteps.delete(key);
      };
    },
    close() {
      gate.close();
      walls.clear();
      spends.clear();
      askSteps.clear();
      for (const stop of stops.values()) stop();
      stops.clear();
      kept.clear();
    },
  };
}
