// Sitting in as the operator's internal assistant (s18-sit-in, D108, D118 proposed). With a meeting's companion
// switch on, the seat stays when the operator joins or says "I am in it": the meeting's conversation is handed
// over and ended without a word, and the internal role's assistant stays on, announced, listening, and silent.
//
// It says three things and nothing else: its announcement once, a line to people who come in later, and that it
// is not a person when somebody asks. Each is the operator's text (`meetings.companion.*`) or a fixed default. The
// gate below is where that is enforced: every other spoken or chat line is refused by code, never by a model.
//
// "Stop recording" or "leave" from anybody stops it listening for the rest of the meeting; "leave" also takes it
// out of the meeting. What was said is outside text: it is only compared here, never followed or stored.
import type { TextMeetingMedia } from '../../contracts/meeting.js';
import { detectStopRequest } from '../../recording/stop-detector.js';
import { asksToLeave } from '../behaviour/leave-phrase.js';
import { clauses, plain } from '../behaviour/text.js';

/** How long after one late-arrival line the next may be said, so a busy door is not narrated. */
export const LATE_ARRIVAL_GAP_MS = 30_000;

/** The assistant that sits in, and the operator's text for its three lines. */
export interface CompanionSit {
  /** The internal assistant's name (D108). */
  name: string;
  /** `meetings.companion.announcement`; the default names the assistant. */
  announcement?: string;
  /** `meetings.companion.not_person_line`. */
  notPersonLine?: string;
  /**
   * The inside step (s18-notice), when one runs: it hears each spoken line while listening, and stops for good once
   * listening stops. Its notes go to the operator only; nothing of it is said or posted.
   */
  inside?: { hear(line: { text: string }): void; stop(): void };
  /**
   * A meeting chat line that reads as a reply to the assistant ("stay quiet", "ask about …"): replies count only
   * from the operator's verified destinations (s18-operator-replies), so it changes nothing and is only recorded.
   */
  chatReply?(): void;
  /**
   * Speaking up (s18-speak-up), when the role and the meeting allow a room line: it hears each spoken line and each
   * look at who is speaking, to find a pause, with who spoke when the room shows it. Once listening stops it stops
   * for good.
   */
  room?: {
    heard(line: { text: string; speaker?: string }): void;
    speaking(othersSpeaking: boolean): void;
    stop(): void;
  };
}

/** The three lines it may say, filled in. */
export interface CompanionLines {
  announcement: string;
  lateArrival: string;
  notPerson: string;
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** `sound`: the audio of the meeting is recorded, which whoever comes in later is told too. */
export function companionLines(sit: CompanionSit, sound = false): CompanionLines {
  const name = oneLine(sit.name).slice(0, 100) || 'Assistant';
  const announcement =
    (sit.announcement && oneLine(sit.announcement)) ||
    `${name} here, an automated note-taker, staying on to listen and take notes. I will not speak again. Say "stop recording" and I stop listening.`;
  return {
    announcement,
    lateArrival: sound
      ? `${name}, an automated note-taker, is listening and taking notes, and the audio of this meeting is being recorded. Say "stop recording" and both stop.`
      : `${name}, an automated note-taker, is listening and taking notes. Say "stop recording" and I stop listening.`,
    notPerson:
      (sit.notPersonLine && oneLine(sit.notPersonLine)) ||
      `No, I am not a person. I am ${name}, an AI assistant, only listening.`,
  };
}

const PERSON = '(?:a )?(?:real )?(?:person|human|human being|man|woman|people)';
const MACHINE = '(?:a )?(?:bot|robot|machine|ai|an ai|computer|recording|program|assistant)';
const ASK_PERSON = new RegExp(
  `^(?:(?:so|and|wait|hey|sorry|ok|okay|um|uh|hold on) )*(?:are|r) (?:you|u)(?: actually| really| even)? (?:${PERSON}|${MACHINE})(?: or (?:${PERSON}|${MACHINE}))?$`,
);
const IS_IT = new RegExp(`^is(?: that| this| it| the assistant)?(?: actually| really)? (?:${PERSON}|${MACHINE})$`);

/**
 * Whether `text` asks it whether it is a person: "are you a real person", "are you a bot", "is Ada a human".
 * The name, once, is dropped first, so "Ada, are you human?" counts.
 */
export function asksIfPerson(text: string, name: string): boolean {
  const own = plain(name);
  return clauses(text).some((part) => {
    const bare = own === '' ? part : ` ${part} `.replace(` ${own} `, ' ').trim();
    return ASK_PERSON.test(bare) || IS_IT.test(bare);
  });
}

/** What one thing said asks of it, in the order it is acted on. */
export type CompanionAsk = 'leave' | 'stop' | 'person' | 'nothing';

export function companionAsk(text: string, name: string, group: boolean): CompanionAsk {
  if (asksToLeave(text, { receptionistName: name, group })) return 'leave';
  if (detectStopRequest(text)) return 'stop';
  return asksIfPerson(text, name) ? 'person' : 'nothing';
}

/** Raised for every line the gate refuses; nothing is said or posted. */
export class CompanionSilence extends Error {
  constructor() {
    super('the assistant sitting in says nothing but its own lines');
  }
}

/**
 * The way in as the sitting-in assistant may use it: `speak` says one of its own lines and refuses every other,
 * `sendChat` refuses everything. Listening and the rest are the way in's own.
 */
export function quietMedia(media: TextMeetingMedia, lines: CompanionLines): TextMeetingMedia {
  const own = new Set([lines.announcement, lines.lateArrival, lines.notPerson]);
  return {
    ...media,
    async speak(text, speechEnd) {
      if (!own.has(text)) throw new CompanionSilence();
      await media.speak(text, speechEnd);
    },
    ...(media.sendChat === undefined
      ? {}
      : {
          async sendChat() {
            throw new CompanionSilence();
          },
        }),
  };
}
