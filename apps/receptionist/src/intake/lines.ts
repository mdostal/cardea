// What the setup interview says in fixed words (S16-09): the opening, the goodbyes, and what is said when a
// password was read out. What is read back is in readback.ts.
import type { ScriptedLines } from '@cardea/conversation';
import type { Draftee } from './checklist.js';

export const SECRET_LINE =
  'Please do not tell me passwords or codes. I did not keep that one. You enter those yourself, in the setup wizard on your own computer.';
export const STOPPED_LINE =
  'All right, I have stopped taking notes, so I will end the interview here. What you told me before is still in the draft. Goodbye.';
export const PAUSED_LINE =
  'No problem. I have kept everything you told me, and next time we carry on from here. Thank you, and goodbye.';
export const FINISHED_LINE =
  'That is everything I need, thank you. I have written it all up. Read it through on the page, change what you like, and press Create. Nothing is switched on before that. Goodbye.';
/** After a failed model call: the turn is not lost, and the conversation goes on. */
export const STUMBLES = [
  'Sorry, I missed that for a moment.',
  'Sorry, I lost the thread there for a second.',
  'I am having a little trouble hearing myself think.',
] as const;

const INTRO =
  'This is the setup call, so it is a bit different from the calls I take later: I ask about your work, and you tell me what you want from your receptionist. It takes about fifteen minutes. You can stop at any time and we pick it up later. If you have no strong view on something, say so and I suggest what usually works. Please do not read out any passwords.';

/** Said when the install knows something already, so that nobody starts from nothing. */
const KNOWN_LINE =
  'I already have your company name and what is in your checked knowledge, so I will not ask for that again. If I write something down wrong, click it on the page and type over it.';

/** First words. In a meeting the announcement (what it is, what is kept) is said before them. */
export function openingLine(question: string, opts: { resumed: boolean; announced?: string; known?: boolean }): string {
  const hello = opts.announced ?? 'Hello, I am Cardea, and I help you set up your receptionist.';
  return opts.resumed
    ? `${hello} Good to have you back. I still have what you told me, so we carry on from where we stopped. ${question}`
    : [hello, INTRO, ...(opts.known === true ? [KNOWN_LINE] : []), question].join(' ');
}

/** The engine's fixed lines in an interview. */
export const INTAKE_LINES: ScriptedLines = Object.freeze({
  apology: 'Sorry, I missed that. Could you say it again?',
  limit: 'We have been talking for a long time, so let us stop here. I have kept everything you told me. Goodbye.',
  refusal: 'I cannot help with that one. Let us carry on with your receptionist.',
  replyRedirect: 'Let me put that another way. What else should I know about your calls?',
  handoff:
    'I am having trouble on my side, so let us stop here. I have kept everything you told me, and we can carry on later. Goodbye.',
  withheld: 'Let us carry on with your receptionist.',
  emptyReply: 'Go on, I am listening.',
});

/** Words a phrase may start with that are not somebody's name: those are not lowered. */
const ORDINARY =
  /^(?:the|an?|our|my|their|your|its?|only|every|all|any|anything|anybody|no|not|none|new|existing|mostly|one|two|both|staff|people|patients|customers|clients|callers|complaints|private|prices|answers?|relaxed|friendly|calm|warm|urgent|questions|when|if|say|take)\b/i;
/** A phrase as it reads after a colon; a name keeps its capital. */
export const lower = (text: string): string =>
  ORDINARY.test(text) ? `${text[0]?.toLowerCase()}${text.slice(1)}` : text;

const labelAloud = (label: string): string =>
  /^[A-Z][a-z]/.test(label) ? label[0]?.toLowerCase() + label.slice(1) : label;

/** How a receptionist is named aloud: "the front desk". */
export const spoken = (one: Draftee): string =>
  /^(?:the|my|our|your) /i.test(one.label) ? lower(one.label) : `the ${labelAloud(one.label)}`;

/** A time zone as people say it: `America/New_York` is "New York time". */
export const zoneAloud = (zone: string): string =>
  /^[A-Za-z_]+(?:\/[A-Za-z_+\-0-9]+)+$/.test(zone) ? `${zone.split('/').at(-1)?.replaceAll('_', ' ')} time` : zone;

export const wordsIn = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/** How long it waits after "I will be right back" before silence counts again (PANT-3398). */
export const WAIT_MINUTES = 15;
export const WAIT_LINE = `Of course, take your time. I will wait here for up to ${WAIT_MINUTES} minutes. Just say something when you are back.`;
export const BACK_LINE = 'Welcome back.';
/** What happens to what is said here, in the order it happens. True of every way in: browser, phone and meeting. */
export const START_LINE =
  'You have already started: this conversation is the first step. I write down what you tell me as a draft. Afterwards you check the draft in the Cardea page in your browser, under Interviews, change anything you like, press Create and approve it. Then you can talk to your new receptionist to try it. It answers nobody outside until you switch that on.';
/** Plainly what this conversation cannot do, and where it is done instead. */
export const CANNOT_LINE =
  'I cannot change anything from this conversation: I only write the draft. You make changes, switch things on and type any keys yourself, in the Cardea page in your browser or on the computer it runs on. Never tell me a key.';
