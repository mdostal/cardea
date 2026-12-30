// Whether a caller left anything that can be passed on (PANT-4161). "I have kept your message" is only said to a
// caller who left one: wanting to speak to somebody, a greeting, a name or a yes is not a message. Decided from their
// words in code, because the model may not have kept a reason yet. Their words are read here and go nowhere.

/** Asks to be put through and nothing more: "I'd like to talk to Robin, please". */
const WANTS_SOMEBODY =
  /\b(?:speak|talk|connect(?:ed)?|put (?:me )?through|get (?:a )?hold)\b(?:\s+\S+){0,2}?\s+(?:to|with|of)\b(?:\s+[^\s.,!?]+){1,4}$|^(?:is|are)\s+(?:[^\s]+\s+){1,3}(?:there|in|around|available|free)$/i;
/** Says who they are and nothing more. */
const SAYS_WHO =
  /^(?:(?:yes|hi|hello|hey|so|well|um|uh)\s+)*(?:my name(?: is|'s)|this is|it's|it is|i'm|i am)(?:\s+\S+){1,4}$/i;
const SAYS_WHY = /\b(?:about|because|regarding|calling|return(?:ing)?|need|want)\b/i;
const ABOUT = /\b(?:about|because|regarding)\b/i;
/** Fewer words than this are an answer, not a message. */
const FEWEST_WORDS = 4;

function saysSomething(sentence: string): boolean {
  const words = sentence
    .replace(/[,;:"]+/g, ' ')
    .replace(/\b(?:please|thanks|thank you)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (words.split(' ').length < FEWEST_WORDS) return false;
  if (WANTS_SOMEBODY.test(words)) return ABOUT.test(words);
  return !SAYS_WHO.test(words) || SAYS_WHY.test(words);
}

/** `said`: the caller's own lines, in order. */
export const leftSomething = (said: readonly string[]): boolean =>
  said.some((line) => /\d(?:[\s().-]*\d){6}|\S@\S+\.\S/.test(line) || line.split(/[.!?]+/).some(saysSomething));

/** They had the wrong number: nothing they said is for anybody here. */
const WRONG_NUMBER = /\bwrong (?:number|person|place|company)\b/i;
/** A question that still asks for something to be passed on or done. */
const PASS_ON =
  /\b(?:tell|ask|let|give|pass|have|remind)\b.*\b(?:him|her|them|know|call|ring|\p{Lu}\p{L}+)\b|\bcall (?:me|us)\b/u;

/**
 * Whether somebody who said goodbye before a message was taken left one (PANT-4295): something that says more than
 * a name or a wish to be put through, and is not only a question of theirs that was answered.
 */
export const leftMessage = (said: readonly string[]): boolean => {
  if (said.some((line) => WRONG_NUMBER.test(line))) return false;
  const told = said.flatMap((line) => line.match(/[^.!?]+[.!?]*/g) ?? []);
  return leftSomething(told.filter((sentence) => !sentence.includes('?') || PASS_ON.test(sentence)));
};
