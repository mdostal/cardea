// Everything the receptionist says in a meeting that no model wrote (j3-meeting-screening, meetings plan
// 4.9, D26). These lines are the promises made to people who did not choose to talk to an AI: what it is,
// whom it answers for, what is kept, how to stop that, and that it is leaving. Fixed text in code; only
// the receptionist's name and whom it answers for come from its configuration, and, in the purpose line, what
// `about.ts` lets it say about this one meeting and the operator's department and purpose (PANT-3003).
import { sameName } from '../../character/meeting-name.js';
import { fillAnswersFor, SOMEBODY } from '../../store/answers-for.js';
import type { MeetingAbout } from './about.js';
import { noticeIn } from './opening-notice.js';
import type { Stance } from './stance.js';
import { isQuestion, sentencesOf } from './turns.js';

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
  /**
   * What follows the hello of a greeting picked from the assistant's own list (PANT-3657), as it is said. The hello is
   * `openingLine`; the rest is said once, never to whoever joins later.
   */
  greeting?: { extra?: string; question?: string };
  /** What it may say about this meeting and what it is there for (PANT-3003); absent: the default purpose line. */
  about?: MeetingAbout;
}

/** The default opening line template, shown as the suggestion in the wizard. */
export const DEFAULT_MEETING_OPENING_LINE = 'Hello, this is {name} with {answers_for}.';

/** The default line of a receptionist that has no name but the company's: the company is said once (PANT-3285). */
const NAMELESS_OPENING_LINE = 'Hello, this is the assistant for {answers_for}.';

/** The longest meeting title, in words, that the short opening asks about (PANT-3285). */
const TITLE_ASKED_WORDS = 4;

const nameless = ({ receptionistName, answersFor }: MeetingNames): boolean => sameName(receptionistName, answersFor);

/** Fills `{name}` and `{answers_for}` in an opening line template. */
export function renderOpeningLine(template: string, names: MeetingNames): string {
  const { receptionistName, answersFor } = names;
  const line = template === DEFAULT_MEETING_OPENING_LINE && nameless(names) ? NAMELESS_OPENING_LINE : template;
  return fillAnswersFor(line, answersFor)
    .replaceAll('{name}', receptionistName)
    .replaceAll('{receptionistName}', receptionistName);
}

/** What is said when audio is recorded; the wizard quotes it (`wizard/steps/recording.ts`). */
export const MEETING_AUDIO_LINE =
  'The audio of this meeting is being recorded, and I take notes. Say "stop recording" and both stop.';

/** The same where the opening line has just said that notes are taken and how to stop that (PANT-4526). */
const MEETING_AUDIO_TOO_LINE =
  'The audio of this meeting is being recorded as well. Say "stop recording" and both stop.';

/** About how long a letter of a line takes to say. */
export const SPEECH_MS_PER_CHAR = 65;
/** An assistant that only listens is through with its opening before this. */
export const SHORT_OPENING_MS = 8_000;

/** The recording notice: what is kept, and how to stop it. Said as it is after any opening, a cover one too. */
export function meetingRecordingNotice({ notes, audio }: Kept): string {
  if (audio) {
    return MEETING_AUDIO_LINE;
  }
  if (notes) return 'I take notes. Say "stop recording" and I stop.';
  return 'Nothing said here is being recorded.';
}

/**
 * The part of an opening line for whoever comes later: up to the sentence that says who speaks. An opening may go
 * on with a joke or a question, and said again at every arrival that stops the meeting. Undefined, for the
 * default line, where it never says who speaks.
 */
export function helloOf(names: MeetingNames): string | undefined {
  if (names.openingLine === undefined) return undefined;
  const sentences = sentencesOf(renderOpeningLine(names.openingLine, names));
  const says = (sentence: string) =>
    [names.receptionistName, names.answersFor].some((name) => name.trim() !== '' && sentence.includes(name));
  const at = sentences.findIndex((sentence) => says(sentence));
  return at === -1
    ? undefined
    : sentences
        .slice(0, at + 1)
        .join(' ')
        .trim();
}

const CUT_OFF = 'I was cut off for a moment and am back.';

/** The first words of a receptionist that is in again after it was cut off: that it was, and who it is. */
export const backAgainLine = (names: MeetingNames): string =>
  `${CUT_OFF} ${helloOf(names) ?? renderOpeningLine(DEFAULT_MEETING_OPENING_LINE, names)}`;

/**
 * Says the opening line (operator's or default) followed by what is kept. It is also all that is said again for
 * whoever joins later: what it is and that it takes notes, without the question (PANT-3285).
 */
export function meetingAnnouncement(
  names: MeetingNames,
  kept: Kept = { notes: true, audio: false },
  /** What is said right after it. */
  then = '',
): string {
  const intro =
    names.openingLine !== undefined
      ? renderOpeningLine(names.openingLine, names)
      : renderOpeningLine(DEFAULT_MEETING_OPENING_LINE, names);
  if (!kept.notes || noticeIn(`${intro} ${then}`, [names.receptionistName, names.answersFor]) === undefined)
    return `${intro} ${meetingRecordingNotice(kept)}`;
  // The operator's own line says it already, and once is enough. That sound is recorded is always said in fixed words.
  return kept.audio ? `${intro} ${MEETING_AUDIO_TOO_LINE}` : intro;
}

/**
 * All that an assistant says to begin with that only listens (PANT-4526), and again for whoever comes later: who it is
 * and what is kept, in one line without a question. Of the operator's own opening line it uses the part up to who
 * speaks, and its notice where it has one; where that takes too long, the usual words, and shorter ones.
 */
export function listeningOpening(names: MeetingNames, kept: Kept): string {
  const { receptionistName, answersFor, openingLine } = names;
  const statements = (line: string): string =>
    sentencesOf(line)
      .filter((sentence) => !isQuestion(sentence))
      .join(' ');
  const hello = statements(helloOf(names) ?? '');
  const own =
    openingLine === undefined || kept.audio || !kept.notes
      ? undefined
      : noticeIn(renderOpeningLine(openingLine, names), [receptionistName, answersFor])?.filter(
          (sentence) => !hello.includes(sentence),
        );
  const usual = renderOpeningLine(DEFAULT_MEETING_OPENING_LINE, names);
  const notice = meetingRecordingNotice(kept);
  // In again: who it is they heard before.
  const back = hello.startsWith(CUT_OFF) ? [`${CUT_OFF} ${notice}`, `I am back. ${notice}`] : [];
  const lines = [
    ...(hello === '' || own === undefined ? [] : [[hello, ...own].join(' ')]),
    ...(hello === '' ? [] : [`${hello} ${notice}`]),
    ...back,
    `${usual} ${notice}`,
    `Hello, I am ${receptionistName}. ${notice}`,
    `${receptionistName} here. ${notice}`,
  ];
  const short = lines.find((line) => line.length * SPEECH_MS_PER_CHAR < SHORT_OPENING_MS);
  return short ?? `I am an AI assistant. ${notice}`;
}

/**
 * What follows the announcement. With `asks`, it opens the conversation; without, it says how to speak to it.
 * Taking part or hosting, that is one short question (PANT-3285): the announcement already said who it is and
 * that it takes notes. A short title goes into the question; a long one is left out.
 */
export function meetingPurposeLine(names: MeetingNames, asks: boolean, stance: Stance = 'meeting'): string {
  // Just take notes (PANT-3660): the announcement said who it is and that it takes notes, and that is all it says.
  if (stance === 'notes') return '';
  const { extra, question } = names.greeting ?? {};
  if (extra !== undefined || question !== undefined) {
    // The picked question takes the place of the usual one; everything else about the purpose stays as it is.
    const { greeting: _said, ...rest } = names;
    const usual =
      asks && question !== undefined && stance !== 'screen' ? '' : purposeLine(rest, asks, stance, question);
    return [extra, asks && stance !== 'screen' ? question : undefined, usual].filter(Boolean).join(' ');
  }
  return purposeLine(names, asks, stance);
}

function purposeLine(
  { receptionistName, answersFor, about, openingLine }: MeetingNames,
  asks: boolean,
  stance: Stance,
  question?: string,
): string {
  const { title, company, department, purpose } = about ?? {};
  if (stance !== 'screen') {
    const short = title !== undefined && title.split(' ').length <= TITLE_ASKED_WORDS;
    const ask = short ? `How can I help with ${title}?` : 'How can I help?';
    // Without a name of its own it is called by what it is, so that the company is not said twice.
    const call = sameName(receptionistName, answersFor) ? '"hey assistant"' : receptionistName;
    // The operator's own opening line says what they want said: the purpose is not read out after it, and a line
    // that already asks something is not followed by a second question.
    if (openingLine !== undefined && asks && openingLine.includes('?')) return '';
    const why = purpose === undefined || openingLine !== undefined ? '' : `${purpose} `;
    return `${why}${asks ? ask : `Say ${call} when you need me.`}`;
  }
  const quiet = `I will stay out of the way; say ${receptionistName} when you want to talk to me.`;
  if (title === undefined && company === undefined && department === undefined && purpose === undefined) {
    const line = `I am here to find out what this meeting is about and to pass it on to ${answersFor}.`;
    return asks ? `${line} ${question ?? 'Who is here, and what would you like to talk about?'}` : `${line} ${quiet}`;
  }
  // The meeting it was invited to, and the guest's company only when the invitation shows it (PANT-3003).
  const here = title === undefined ? 'I am here for this meeting' : `I am here for ${title}`;
  const sounds = company === undefined ? '' : `, and from the invitation it sounds like you work for ${company}`;
  const why =
    purpose ??
    `${department === undefined ? 'I' : `I am with ${department}, and I`} will find out what you would like to talk about and pass it on to ${answersFor}.`;
  // An unknown company is asked for, never guessed.
  const ask =
    question ??
    (company === undefined
      ? 'Who is here, and which company are you with?'
      : 'Who am I speaking with, and what would you like to talk about?');
  return `${here}${sounds}. ${why} ${asks ? ask : quiet}`;
}

/**
 * The first words in a meeting, spoken before anyone is heard: the announcement, then the purpose. Taking notes only,
 * the announcement alone.
 */
export function meetingOpening(names: MeetingNames, kept: Kept, asks: boolean, stance: Stance = 'meeting'): string {
  if (stance === 'notes') return listeningOpening(names, kept);
  const purpose = meetingPurposeLine(names, asks, stance);
  return `${meetingAnnouncement(names, kept, purpose)} ${purpose}`.trim();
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

/**
 * What a host says when a reply only echoed what it heard, or only said that it cannot or does not know
 * (PANT-3281): one question that moves the call on. Each is asked again only after the others.
 */
export const meetingMoveOnLines = (answersFor: string): readonly string[] => [
  'What would help you most right now?',
  `What would you like me to pass on to ${answersFor}?`,
  'Shall I ask the team to get back to you?',
];

/** Said once each time by whoever runs a meeting and hears nobody, before it leaves and comes back (PANT-4301). */
export const MEETING_AUDIO_REJOIN_LINE = "My audio isn't working. Let me rejoin.";

/** Its first words back in a meeting it runs. Everybody there was told before that it takes notes. */
export const meetingBackLine = (): string => 'I am back. Please go on from where we were.';

export const MEETING_AUDIO_GAVE_UP_START = 'I still cannot hear anyone, so I cannot go on.';
/** It ran the meeting and hears nobody after coming back twice: its last words. */
export const meetingGaveUpLine = (answersFor: string): string =>
  `${MEETING_AUDIO_GAVE_UP_START} ${answersFor} will follow up with you. Goodbye.`;

/**
 * The answer to a goodbye (PANT-3314): a short thanks and goodbye, by name where one was given. It promises
 * nothing and says nothing of what happens next.
 */
export function meetingGoodbyeLine(name?: string): string {
  return name === undefined ? 'Thank you for your time. Goodbye.' : `Thank you for your time, ${name}. Goodbye.`;
}

/**
 * A second goodbye in a row (PANT-4925): two receptionists can trade goodbyes for the whole meeting. It says so,
 * warmly, and anything new that is said goes on with the call.
 */
export const MEETING_GOODBYE_AGAIN_LINE =
  "Hey, I think we've already said goodbye — unless there's something else you wanted to cover, I'll go ahead and wrap up here.";
/** A third goodbye in a row (PANT-4925): its last words before it leaves. */
export const MEETING_GOODBYE_HANG_UP_LINE =
  "Sounds like we're all set, so I'm going to go ahead and hang up now. Have a great day!";

/**
 * The answer to the first abusive turn (PANT-4925): the captions mishear accents, so it asks before it believes.
 */
export const MEETING_ABUSE_CLARIFY_LINE =
  "Excuse me, did I hear that right? I just want to make sure I didn't mishear you.";
/** Its last words after a second abusive turn, or a yes to whether it heard right (PANT-4925). */
export const MEETING_ABUSE_EXIT_LINE = "I'm going to end this call here since this isn't productive. Goodbye.";

/**
 * The farewell said in a meeting where a call says "Thank you for calling" (PANT-3754): nobody in a meeting called.
 */
export const MEETING_FAREWELL_LINE = meetingGoodbyeLine();

const SPEAKS_OF_CALLING = /\bcall(?:ing|ers?)\b/i;
const THANKS_FOR_CALLING = /\b(thank you|thanks)( so much| very much)? for calling\b/gi;

/**
 * A closing line as it is said in a meeting (PANT-3754): one written for the phone that speaks of calling or of a
 * caller gives way to `instead`, which does not.
 */
export const meetingClosingLine = (line: string, instead: string): string =>
  SPEAKS_OF_CALLING.test(line) ? instead : line;

/** A sentence of the model's in a meeting: "thank you for calling" becomes "thank you for your time" (PANT-3754). */
export const withoutCalling = (sentence: string): string =>
  sentence.replace(
    THANKS_FOR_CALLING,
    (_all, thanks: string, much: string | undefined) => `${thanks}${much ?? ''} for your time`,
  );

/** Said once when what was heard twice in a row could not have been words (PANT-3314). */
export const MEETING_UNCLEAR_LINE = 'Sorry, I could not make that out.';

/**
 * Said once to somebody who speaks a language it does not (PANT-3314): which languages it speaks, and the offer
 * of a message it makes to everyone. `languages` are names as people say them ("English").
 */
export function meetingLanguagesLine(languages: readonly string[], answersFor: string): string {
  const spoken =
    languages.length <= 1
      ? (languages[0] ?? 'English')
      : `${languages.slice(0, -1).join(', ')} and ${languages.at(-1) as string}`;
  return `Sorry, I only speak ${spoken}. I can take a message for ${answersFor}.`;
}

/** All it says when the operator tells it to be quiet, or lifts that (PANT-4524). */
export const MEETING_QUIET_LINE = 'Okay.';
/** Only listening, all it had to say to its name was a question (PANT-4525). */
export const MEETING_ONLY_NOTES_LINE = 'I only take notes in this meeting.';

/** Once in a meeting, to somebody with another name who tells it to be quiet: only the operator can. */
export const meetingNotYoursLine = (answersFor: string): string => `Only ${answersFor} can do that.`;

/**
 * The answer to "are you a person?" while it only listens or is not spoken to (s48), whichever way it is asked:
 * "I'm <name>, an AI assistant for <whom it answers for>" (PANT-4924).
 */
export function meetingNotPersonLine(receptionistName: string, answersFor: string): string {
  if (answersFor === SOMEBODY) return `I'm not a person. I'm ${receptionistName}, an AI assistant.`;
  if (sameName(receptionistName, answersFor)) return `I'm not a person. I'm an AI assistant for ${answersFor}.`;
  return `I'm not a person. I'm ${receptionistName}, an AI assistant for ${answersFor}.`;
}

/** Asked which languages it speaks (s48-language-once): code says what is so, never the model. */
export function meetingLanguagesAnswer(languages: readonly string[] | 'any'): string {
  if (languages === 'any') return 'I speak English, and I try to answer you in your own language.';
  if (languages.length <= 1) return `I only speak ${languages[0] ?? 'English'}.`;
  return `I speak ${languages.slice(0, -1).join(', ')} and ${languages.at(-1) as string}.`;
}

/** The one read-back of a name the captions may have misheard (PANT-2716). */
export function meetingNameReadBack(name: string): string {
  return `Did I get that right: ${name}?`;
}

/** Said where the operator joins by themselves: they were asked, and the meeting waits. */
export function meetingOperatorAskedLine(answersFor: string): string {
  return `I have asked ${answersFor} to join this meeting. Please wait a moment.`;
}

/**
 * Said once after the opening line and posted in the chat when the seat takes room pictures (s20-guest-allow,
 * decision 4): a fixed, reviewed sentence, never written by a model.
 */
export function roomPictureAskLine(answersFor: string): string {
  return `${answersFor} sees only the video of people who allow it. To allow yours, say or type "show my video". To stop, say or type "stop showing me".`;
}

/** The longest name a confirmation repeats. */
const ROOM_NAME_MAX = 60;

/**
 * Confirms that a person allowed their own video, aloud when they said it and in the chat. `name` is the name
 * the meeting showed: untrusted, cut short and stripped of control characters, said as a name and nothing else.
 */
export function roomPictureAllowedLine(name: string, answersFor: string): string {
  const shown = Array.from(name.replace(/[\p{C}"]/gu, '').trim())
    .slice(0, ROOM_NAME_MAX)
    .join('');
  return `${shown ? `${shown}, your` : 'Your'} video is now shown to ${answersFor}. Say or type "stop showing me" at any time to stop.`;
}

/** Said when the operator could not be reached: the meeting can still leave a message. */
export function meetingForwardFailedLine(answersFor: string): string {
  return `Sorry, I could not reach ${answersFor} to join this meeting. I can take a message instead. What would you like me to pass on?`;
}

/** Said before leaving, where the receptionist can still speak. */
export const meetingLeavingLine = (receptionistName: string): string =>
  `This is ${receptionistName}. I am leaving the meeting now. Goodbye.`;

/** The recap when the model has none. */
export const MEETING_RECAP_LINE = 'Everything you told me is in my notes for the team.';

/** Said after the recap, before it ends the meeting for everybody (D104). */
export const MEETING_CLOSING_LINE = 'Goodbye, everyone. I am ending the call now, unless there is something else.';

/**
 * Said instead, hosting, when the model ends the call while others are still there besides whoever said goodbye: it
 * ends the call for everybody only when one of them agrees (PANT-3323).
 */
export const MEETING_END_FOR_ALL_QUESTION = 'Shall I end the call for everyone?';

/** Its last words when somebody answers that. */
export const MEETING_ENDING_LINE = 'Thank you. Goodbye.';

/** Said when somebody says "wait" or "hold on" while it says goodbye (PANT-3307). */
export const MEETING_STILL_HERE_LINE = "I'm still here. Go ahead.";

/** Said when the operator takes the conversation over, and when they hand it back. */
export function meetingTakeoverLines({ receptionistName, answersFor }: MeetingNames): {
  taken: string;
  released: string;
} {
  return {
    taken: `A person from ${answersFor} is speaking through me now.`,
    released: `This is ${receptionistName} again.`,
  };
}
