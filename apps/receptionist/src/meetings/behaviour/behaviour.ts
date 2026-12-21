// How the receptionist behaves in one meeting (j3-meeting-screening, meetings plan 4.9): when it speaks,
// when it only listens, and when everybody is told again what it is. Rules in code, not manners left to
// the model (D26, D38).
//
// `wrap` puts the rules around the conversation engine, inside the recording and the event stream. So
// everything that is said is heard, kept in the notes and read for "stop recording", and only what is
// meant for the receptionist goes on to the model and counts as a turn. A request to leave ends the
// conversation here, with the leaving line and without the model.
//
// A speaker label is the meeting service's text. Here it is only counted: a second one means a group.
import type { ContentPart, ReplyEvent, Turn } from '@cardea/conversation';
import type { ConversationHost, LiveConversation } from '../../contracts/channel.js';
import { FOLLOW_UP_MS, isAddressed, type OwnTurn } from './addressed.js';
import { asksToLeave } from './leave-phrase.js';
import {
  type Kept,
  type MeetingNames,
  meetingAnnouncement,
  meetingForwardFailedLine,
  meetingLeavingLine,
  meetingOpening,
} from './lines.js';

/** The reason of the `end` event a request to leave gives; the runner leaves with it. */
export const ASKED_TO_LEAVE = 'asked_to_leave';
/** More people than this besides the receptionist, and it speaks only when it is spoken to. */
export const CONVERSATION_PEOPLE = 2;
/** Where nobody reports who joins: how often the announcement is repeated. */
export const REPEAT_EVERY_MS = 15 * 60_000;
/** Whoever came in so soon after the announcement began has heard most of it, or hears the next one. */
export const REPEAT_GAP_MS = 10_000;
/** Where nobody reports who joins, the first words to the receptionist this soon are from who was there. */
const FIRST_WORDS_MS = 60_000;
/** Roughly how long one character takes to say, for a way in that does not report the end of speech. */
const SPEECH_MS_PER_CHAR = 65;

export interface MeetingBehaviourDeps {
  names: MeetingNames;
  clock: { now(): number };
  /** `meetings.listen`. */
  listen: 'conversation' | 'addressed';
  /** How many people besides the receptionist the invitation names; undefined when nobody knows. */
  otherAttendees?: number;
  /** The invitation names the operator. */
  operatorAttends?: boolean;
  /** What is being kept of the meeting now. */
  kept?(): Kept | undefined;
}

export interface MeetingBehaviour {
  readonly names: MeetingNames;
  /** Raw audio has no words yet. In a group, wait for the address matcher. */
  mayInterrupt(text?: string, speaker?: string): boolean;
  /** The rules around the engine of every conversation held in this meeting. */
  wrap(host: ConversationHost): ConversationHost;
  /** The first line of a conversation: the fixed opening, or the offer to take a message. */
  openingLine(mode: 'screen' | 'message_only', kept?: Kept): string;
  /** The receptionist was let in and is about to say its opening line. */
  joined(way: { reportsParticipants: boolean }): void;
  /** The joiner reports that somebody came in. */
  participantJoined(): void;
  /** The announcement that has to be said again now, if any. Saying it is up to the caller. */
  dueAnnouncement(): string | undefined;
}

const textOf = (parts: readonly ContentPart[]): string =>
  parts.map((part) => (part.type === 'text' ? part.text : '')).join(' ');

export function createMeetingBehaviour(deps: MeetingBehaviourDeps): MeetingBehaviour {
  const { names, clock } = deps;
  const keptNow = (): Kept => deps.kept?.() ?? { notes: true, audio: false };
  const voices = new Set<string>();
  let onlyAddressed =
    deps.listen === 'addressed' || deps.operatorAttends === true || (deps.otherAttendees ?? 0) > CONVERSATION_PEOPLE;
  let reportsParticipants = true;
  /** Somebody was heard: from then on a repeated announcement does not open the conversation again. */
  let heard = false;
  let spokenTo = false;
  let announcedAt = Number.NEGATIVE_INFINITY;
  let somebodyCame = false;
  let last: OwnTurn | undefined;

  const again = (): string => {
    announcedAt = clock.now();
    somebodyCame = false;
    return heard ? meetingAnnouncement(names, keptNow()) : meetingOpening(names, keptNow(), !onlyAddressed);
  };

  const wrapped = (inner: LiveConversation): LiveConversation => {
    const { sessionId } = inner;
    let speaker: string | undefined;
    /** It said that it leaves: what is still heard on the way out is not answered. */
    let leaving = false;
    const line = (text: string): ReplyEvent => ({
      type: 'reply',
      reply: { sessionId, parts: [{ type: 'text', text, origin: 'system_notice' }] },
    });

    async function* handler(turn: Turn, signal: AbortSignal): AsyncGenerator<ReplyEvent> {
      const said = textOf(turn.parts);
      if (leaving) return;
      if (speaker !== undefined) voices.add(speaker);
      speaker = undefined;
      // A second person speaks: from here on it is a group, and it does not talk over it.
      if (voices.size > 1) onlyAddressed = true;
      heard = true;

      if (asksToLeave(said, { receptionistName: names.receptionistName, group: onlyAddressed })) {
        leaving = true;
        yield line(meetingLeavingLine(names.receptionistName, names.openingLine !== undefined));
        yield { type: 'end', sessionId, reason: ASKED_TO_LEAVE };
        return;
      }
      // Decided already (the operator was asked to come): nothing is answered, and nothing is counted.
      if (inner.outcome() !== undefined) return;
      if (onlyAddressed && !isAddressed(said, names.receptionistName, last, clock.now())) {
        inner.noteActivity?.();
        return;
      }
      for await (const event of inner.handler(turn, signal)) {
        if (event.type === 'reply') {
          // Just before its own first answer, and so never over an operator who holds the conversation.
          if (!reportsParticipants && !spokenTo && clock.now() - announcedAt >= FIRST_WORDS_MS) yield line(again());
          spokenTo = true;
          const reply = textOf(event.reply.parts);
          last = { said: reply, until: clock.now() + reply.length * SPEECH_MS_PER_CHAR + FOLLOW_UP_MS };
          yield event;
          // Where `yield` returns once the line was said, the time counts from there.
          last.until = Math.max(last.until, clock.now() + FOLLOW_UP_MS);
        } else {
          if (event.type === 'end' && inner.outcome()?.action.type !== 'forward') {
            yield line(meetingLeavingLine(names.receptionistName, names.openingLine !== undefined));
          }
          yield event;
        }
      }
    }

    return {
      ...inner,
      handler,
      noteSpeaker(label) {
        speaker = label.trim() === '' ? undefined : label.trim();
        inner.noteSpeaker?.(label);
      },
    };
  };

  return {
    names,
    mayInterrupt(text, speaker) {
      const label = speaker?.trim();
      const group = onlyAddressed || (label && voices.size > 0 && !voices.has(label));
      if (!group) return true;
      return (
        text !== undefined &&
        (isAddressed(text, names.receptionistName, last, clock.now()) ||
          asksToLeave(text, { receptionistName: names.receptionistName, group: true }))
      );
    },
    wrap: (host) => ({ begin: async (init) => wrapped(await host.begin(init)) }),
    openingLine: (mode, kept = keptNow()) =>
      mode === 'screen' ? meetingOpening(names, kept, !onlyAddressed) : meetingForwardFailedLine(names.answersFor),
    joined(way) {
      reportsParticipants = way.reportsParticipants;
      announcedAt = clock.now();
    },
    participantJoined() {
      somebodyCame = true;
    },
    dueAnnouncement() {
      const since = clock.now() - announcedAt;
      const due = reportsParticipants ? somebodyCame && since >= REPEAT_GAP_MS : since >= REPEAT_EVERY_MS;
      return due ? again() : undefined;
    },
  };
}
