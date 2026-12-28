// What the setup chat says in fixed words (PANT-3394). It is typed, so nothing here says goodbye: the chat
// waits, and what was said stays in the draft.
import type { LlmErrorKind, ScriptedLines } from '@cardea/conversation';

export const SETUP_SECRET_LINE =
  'Please keep passwords, codes and keys out of this chat. I took that one out and did not keep it.';
export const READY_LINE =
  'The plan is ready. Look it over, change anything you like, and choose Create when it is right.';
export const READY_AGAIN = 'Anything else to change? If not, choose Create.';
export const GUESSED_LINE =
  'I filled in the open parts with my own guesses, marked as guesses. Look them over, change anything you like, and choose Create when it is right.';
export const NO_ANSWER_LINE = 'I do not know that one, sorry. The guide in the docs may say more.';
export const NOTED = 'Noted.';
/** A message that changed nothing in the plan says so, and where its words can go (PANT-3516). */
export const NOTHING_CHANGED_LINE =
  'Nothing in the plan changed from that. To keep it, write it in "In your words" under a role in Your plan, beside the chat.';

/** First words of a new chat; `question` is the first open one. */
export const greeting = (question: string): string =>
  `Hello, I am Cardea, and I help you set up your receptionist. Tell me in your own words what you want, and the plan fills in as we go. Nothing is created until you choose Create. ${question}`;

/** Why a turn got no answer, by what went wrong; the words of the person are kept. */
export const FAILED_LINES: Readonly<Record<LlmErrorKind, string>> = Object.freeze({
  auth: 'I cannot think right now: the model refused the key. Your words are kept. Once the key is right, say it again.',
  rate_limit: 'The model is busy or its limit is used up. Your words are kept. Try again in a minute.',
  timeout: 'The model took too long to answer. Your words are kept. Please say that again.',
  unavailable: 'I cannot reach the model right now. Your words are kept. Try again in a moment.',
  invalid_output: 'Sorry, I lost the thread there. Could you put that another way?',
});

/** The engine's fixed lines in a setup chat. */
export const SETUP_LINES: ScriptedLines = Object.freeze({
  apology: 'Sorry, I missed that. Could you say it again?',
  limit: 'That was a lot at once. Could you put it in a shorter message?',
  refusal: 'I cannot help with that one. Let us carry on with your setup.',
  replyRedirect: 'Let me put that another way. What else should I know?',
  handoff: 'I am having trouble answering. Your words are kept, so please try again in a moment.',
  withheld: '',
  emptyReply: NOTED,
});
