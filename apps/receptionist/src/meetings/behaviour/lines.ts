// Everything the receptionist says in a meeting that no model wrote (j3-meeting-screening, meetings plan
// 4.9, D26). These lines are the promises made to people who did not choose to talk to an AI: what it is,
// whom it answers for, what is kept, how to stop that, and that it is leaving. Fixed text in code; only
// the receptionist's name and whom it answers for come from its configuration.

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
}

/** The default opening line template, shown as the suggestion in the wizard. */
export const DEFAULT_MEETING_OPENING_LINE =
  'Hello, this is {name}, an AI assistant answering for {answers_for}.';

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
export function meetingAnnouncement(
  names: MeetingNames,
  kept: Kept = { notes: true, audio: false },
): string {
  const intro =
    names.openingLine !== undefined
      ? renderOpeningLine(names.openingLine, names)
      : renderOpeningLine(DEFAULT_MEETING_OPENING_LINE, names);
  return `${intro} ${keptLine(kept)}`;
}

/** Why it is there. With `asks`, it opens the conversation; without, it says how to speak to it. */
export function meetingPurposeLine({ receptionistName, answersFor }: MeetingNames, asks: boolean): string {
  const purpose = `I am here to find out what this meeting is about and to pass it on to ${answersFor}.`;
  return asks
    ? `${purpose} Who is here, and what would you like to talk about?`
    : `${purpose} I will stay out of the way; say ${receptionistName} when you want to talk to me.`;
}

/** The first words in a meeting, spoken before anyone is heard: the announcement, then the purpose. */
export function meetingOpening(names: MeetingNames, kept: Kept, asks: boolean): string {
  return `${meetingAnnouncement(names, kept)} ${meetingPurposeLine(names, asks)}`;
}

/** Said where the operator joins by themselves: they were asked, and the meeting waits. */
export function meetingOperatorAskedLine(answersFor: string): string {
  return `I have asked ${answersFor} to join this meeting. Please wait a moment.`;
}

/** Said when the operator could not be reached: the meeting can still leave a message. */
export function meetingForwardFailedLine(answersFor: string): string {
  return `Sorry, I could not reach ${answersFor} to join this meeting. I can take a message instead. What would you like me to pass on?`;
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
