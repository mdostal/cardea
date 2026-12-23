// Everything the receptionist says in a meeting that no model wrote (j3-meeting-screening, meetings plan
// 4.9, D26). These lines are the promises made to people who did not choose to talk to an AI: what it is,
// whom it answers for, what is kept, how to stop that, and that it is leaving. Fixed text in code; only
// the receptionist's name and whom it answers for come from its configuration, and, in the purpose line, what
// `about.ts` lets it say about this one meeting and the operator's department and purpose (PANT-3003).
import type { MeetingAbout } from './about.js';

/** What is being kept of the meeting at this moment. */
export interface Kept {
  /** A transcript, which the operator reads afterwards. */
  notes: boolean;
  audio: boolean;
}

export interface MeetingNames {
  receptionistName: string;
  /** Whom the receptionist answers for. */
  answersFor: string;
  /** Operator's own first words (`meetings.opening_line`); undefined uses the default fixed line. */
  openingLine?: string;
  /** What it may say about this meeting and what it is there for (PANT-3003); absent: the default purpose line. */
  about?: MeetingAbout;
}

/** The default opening line template, shown as the suggestion in the wizard. */
export const DEFAULT_MEETING_OPENING_LINE = 'Hello, this is {name}, an AI assistant answering for {answers_for}.';

/** Fills `{name}` and `{answers_for}` in an opening line template. */
export function renderOpeningLine(template: string, { receptionistName, answersFor }: MeetingNames): string {
  return template
    .replaceAll('{name}', receptionistName)
    .replaceAll('{receptionistName}', receptionistName)
    .replaceAll('{answers_for}', answersFor)
    .replaceAll('{answersFor}', answersFor);
}

function keptLine({ notes, audio }: Kept): string {
  if (audio) {
    return 'The audio of this meeting is being recorded, and I keep notes. Say "stop recording" at any time and both stop.';
  }
  if (notes) return 'I keep notes of this conversation. Say "stop recording" at any time and I stop.';
  return 'Nothing said here is being recorded.';
}

/** Says the opening line (operator's or default) followed by what is kept. Repeated for whoever joins later. */
export function meetingAnnouncement(names: MeetingNames, kept: Kept = { notes: true, audio: false }): string {
  const intro =
    names.openingLine !== undefined
      ? renderOpeningLine(names.openingLine, names)
      : renderOpeningLine(DEFAULT_MEETING_OPENING_LINE, names);
  return `${intro} ${keptLine(kept)}`;
}

/** How it is in the meeting (`meetings.stance`): taking part, or screening it as a call. */
export type Stance = 'meeting' | 'screen';

/**
 * Why it is there. With `asks`, it opens the conversation; without, it says how to speak to it. Taking part
 * (the stance `meeting`), it keeps notes and asks nobody who they are.
 */
export function meetingPurposeLine(
  { receptionistName, answersFor, about }: MeetingNames,
  asks: boolean,
  stance: Stance = 'meeting',
): string {
  const quiet = `I will stay out of the way; say ${receptionistName} when you want to talk to me.`;
  const { title, company, department, purpose } = about ?? {};
  if (stance === 'meeting') {
    const here = title === undefined ? '' : `I am here for ${title}. `;
    const line = purpose ?? `I am here to take notes for ${answersFor} and to help where I can.`;
    return `${here}${line} ${asks ? 'What would you like to talk about?' : quiet}`;
  }
  if (title === undefined && company === undefined && department === undefined && purpose === undefined) {
    const line = `I am here to find out what this meeting is about and to pass it on to ${answersFor}.`;
    return asks ? `${line} Who is here, and what would you like to talk about?` : `${line} ${quiet}`;
  }
  // The meeting it was invited to, and the guest's company only when the invitation shows it (PANT-3003).
  const here = title === undefined ? 'I am here for this meeting' : `I am here for ${title}`;
  const sounds = company === undefined ? '' : `, and from the invitation it sounds like you work for ${company}`;
  const why =
    purpose ??
    `${department === undefined ? 'I' : `I am with ${department}, and I`} will find out what you would like to talk about and pass it on to ${answersFor}.`;
  // An unknown company is asked for, never guessed.
  const ask =
    company === undefined
      ? 'Who is here, and which company are you with?'
      : 'Who am I speaking with, and what would you like to talk about?';
  return `${here}${sounds}. ${why} ${asks ? ask : quiet}`;
}

/** The first words in a meeting, spoken before anyone is heard: the announcement, then the purpose. */
export function meetingOpening(names: MeetingNames, kept: Kept, asks: boolean, stance: Stance = 'meeting'): string {
  return `${meetingAnnouncement(names, kept)} ${meetingPurposeLine(names, asks, stance)}`;
}

/**
 * The answer to "can you record us?" or "are you recording?" (PANT-2716, D51): what is kept now, as the
 * setting and the meeting decided it. Nobody in the meeting can start a recording; the operator sets it.
 */
export function meetingRecordingAnswer({ notes, audio }: Kept, answersFor: string): string {
  if (audio) {
    return 'Yes. The audio of this meeting is being recorded, and I keep notes of what each of you says. Say "stop recording" at any time and both stop.';
  }
  if (notes) {
    return `I keep notes of what each of you says, but I am not recording audio in this meeting: that is set by ${answersFor}, not from the meeting. Say "stop recording" at any time and I stop the notes too.`;
  }
  return `Nothing said here is being recorded, and I cannot start a recording from the meeting: that is set by ${answersFor}.`;
}

/** Said when nothing has been heard for a while though people are there (PANT-2716): it went deaf. */
export const MEETING_DEAF_LINE = "Sorry, I can't hear anyone right now.";

/**
 * The answer to a goodbye (PANT-3314): a short thanks and goodbye, by name where one was given. It promises
 * nothing and says nothing of what happens next.
 */
export function meetingGoodbyeLine(name?: string): string {
  return name === undefined ? 'Thank you for your time. Goodbye.' : `Thank you for your time, ${name}. Goodbye.`;
}

/** Said once when what was heard twice in a row could not have been words (PANT-3314). */
export const MEETING_UNCLEAR_LINE = 'Sorry, I could not make that out.';

/** The one read-back of a name the captions may have misheard (PANT-2716). */
export function meetingNameReadBack(name: string): string {
  return `Did I get that right: ${name}?`;
}

/** Said where the operator joins by themselves: they were asked, and the meeting waits. */
export function meetingOperatorAskedLine(answersFor: string): string {
  return `I have asked ${answersFor} to join this meeting. Please wait a moment.`;
}

/** Said when the operator could not be reached: the meeting can still leave a message. */
export function meetingForwardFailedLine(answersFor: string): string {
  return `Sorry, I could not reach ${answersFor} to join this meeting. I can take a message instead. What would you like me to pass on?`;
}

/**
 * Said once a meeting, when nothing anybody says reaches the receptionist (PANT-2804): the room knows it
 * cannot hear them, and that the operator is told.
 */
export function meetingCannotHearLine(answersFor: string): string {
  return `Sorry, I cannot hear anyone in this meeting right now. I am letting ${answersFor} know.`;
}

/** Said before leaving, where the receptionist can still speak. */
export function meetingLeavingLine(receptionistName: string, customOpeningLine = false): string {
  return customOpeningLine
    ? `This is ${receptionistName}. I am leaving the meeting now. Goodbye.`
    : `This is ${receptionistName}, the AI assistant. I am leaving the meeting now. Goodbye.`;
}

/** Said when the operator takes the conversation over, and when they hand it back. */
export function meetingTakeoverLines({ receptionistName, answersFor, openingLine }: MeetingNames): {
  taken: string;
  released: string;
} {
  return {
    taken: `A person from ${answersFor} is speaking through me now.`,
    released:
      openingLine !== undefined
        ? `This is ${receptionistName} again.`
        : `This is ${receptionistName}, the AI assistant, again.`,
  };
}
