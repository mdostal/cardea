// What the setup interview says in fixed words (S16-09): the opening, the read-back of each receptionist,
// the goodbyes, and what is said when a password was read out. The read-back is built from the checklist by
// code, so what somebody agrees to is what the draft holds.
import type { ScriptedLines } from '@cardea/conversation';
import { answerOf, type Checklist, type Draftee } from './checklist.js';
import type { ItemId } from './items.js';

export const SECRET_LINE =
  'Please do not tell me passwords or codes. I did not keep that one. You enter those yourself, in the setup wizard on your own computer.';
export const STOPPED_LINE =
  'All right, I have stopped taking notes, so I will end the interview here. What you told me before is still in the draft. Goodbye.';
export const PAUSED_LINE =
  'No problem. I have kept everything you told me, and next time we carry on from here. Thank you, and goodbye.';
export const FINISHED_LINE =
  'That is everything I need, thank you. I have written it all up as a draft. Nothing is switched on until somebody has read it and agreed. Goodbye.';
/** After a failed model call: the turn is not lost, and the conversation goes on. */
export const STUMBLES = [
  'Sorry, I missed that for a moment.',
  'Sorry, I lost the thread there for a second.',
  'I am having a little trouble hearing myself think.',
] as const;

const INTRO =
  'This is the setup call, so it is a bit different from the calls I take later: I ask about your work, and you tell me what you want from your receptionist. It takes about twenty minutes. You can stop at any time and we pick it up later. Please do not read out any passwords.';

/** First words. In a meeting the announcement (what it is, what is kept) is said before them. */
export function openingLine(question: string, opts: { resumed: boolean; announced?: string }): string {
  const hello = opts.announced ?? 'Hello, I am the automated assistant that helps you set up your receptionist.';
  return opts.resumed
    ? `${hello} Good to have you back. I still have what you told me, so we carry on from where we stopped. ${question}`
    : `${hello} ${INTRO} ${question}`;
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

const lower = (text: string): string => (/^[A-Z][a-z]/.test(text) ? text[0]?.toLowerCase() + text.slice(1) : text);
const clip = (text: string, max: number): string => {
  const plain = text.replace(/[.\s]+$/, '');
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), 1)).replace(/[,;:\s]+$/, '');
};

/** How a receptionist is named aloud: "the front desk". */
export const spoken = (one: Draftee): string =>
  /^(?:the|my|our|your) /i.test(one.label) ? lower(one.label) : `the ${lower(one.label)}`;

const HEARS = {
  outside: 'It is for people outside, who hear public things only.',
  inside: 'It is for your own people.',
  both: 'It is for your own people and for outsiders, who hear public things only.',
} as const;

/** The summary of one receptionist, as it is read out: at most about 550 characters. */
export function summaryOf(list: Checklist, one: Draftee, again: boolean): string {
  const say = (item: ItemId, max = 70): string | undefined => {
    const answer = answerOf(list, one, item);
    return answer === undefined ? undefined : lower(clip(answer.value, max));
  };
  const levels = answerOf(list, one, 'levels');
  const hears =
    levels?.choice !== undefined && levels.choice in HEARS ? HEARS[levels.choice as keyof typeof HEARS] : undefined;
  const parts = [
    `${again ? 'Here it is again' : 'Let me read back'}${again ? ', ' : ' '}${spoken(one)}.`,
    `Its job: ${say('purpose', 90)}.`,
    `Calls it takes: ${say('call_kinds')}.`,
    hears,
    `It never talks about: ${say('never_say', 60)}.`,
    `Goes to a person: ${say('hand_over', 60)}.`,
    `Booking: ${say('booking', 50)}.`,
    'Is that right, or should I change something?',
  ];
  return parts.filter((part) => part !== undefined).join(' ');
}
